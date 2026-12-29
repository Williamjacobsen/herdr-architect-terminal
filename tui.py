"""Architect's Plan tab for text terminals, including Ptyxis/VTE."""
import curses as c
import http.client
import json
import os
import time
import urllib.parse
import xml.etree.ElementTree as ET

from diagram import diagram
from geometry import geometry
from rails import left, right, describe
from tui_text import cells, clean, clip, fit, wrap


class PlanError(Exception):
    pass


class Client:
    def __init__(self):
        url = urllib.parse.urlsplit(os.environ.pop('ARCHITECT_URL'))
        self.conn = http.client.HTTPConnection('127.0.0.1', url.port, timeout=30)
        self.path = url.path
        # A comment or review can stay open longer than Node's idle socket timeout.
        self.headers = {'Origin': 'http://' + url.netloc, 'Content-Type': 'application/json',
                        'Connection': 'close'}

    def request(self, route, data=None):
        method = 'GET' if data is None else 'POST'
        try:
            self.conn.request(method, self.path + route, None if data is None else json.dumps(data), self.headers)
            response = self.conn.getresponse()
            body = response.read()
        except (OSError, http.client.HTTPException) as exc:
            self.conn.close()
            raise PlanError(f'Connection lost: {exc}') from exc
        if response.status == 200 and route.startswith('V'):
            return body
        result = json.loads(body)
        if result.get('error'):
            raise PlanError(result['error'])
        return result


def colors():
    # Architect dark theme, with indexed equivalents for older terminfo databases.
    bg, surface, raised = (0x111720, 233), (0x1f252d, 235), (0x262c34, 236)
    fg, muted, dim = (0xeeeeef, 255), (0xa5abb4, 248), (0x818994, 245)
    blue, violet = (0x91b6ee, 110), (0xb9a0e2, 141)
    mint, amber, rose = (0x89c5aa, 115), (0xd9be82, 180), (0xe58c9a, 174)
    palette = dict(text=(fg,bg), bold=(fg,bg), muted=(muted,bg), dim=(dim,bg),
                   accent=(blue,bg), selected=(blue,raised), good=(mint,bg), warn=(amber,bg),
                   bad=(rose,bg), line=((0x424c59,239),bg), focus=(bg,blue), card=(fg,raised),
                   active=(blue,raised), external=(violet,bg), field=(blue,surface),
                   datatype=(muted,surface), constraint=(violet,surface), body=(fg,surface))
    for role, color in [('good',mint), ('warn',amber), ('bad',rose), ('external',violet)]:
        palette[role+'Body'] = (color,surface)
        palette[role+'Header'] = (bg,color)
    index = 0 if c.COLORS >= 1 << 24 else 1
    styles = {}
    for i, (name, (fg,bg)) in enumerate(palette.items(), 1):
        if c.COLORS >= 256:
            c.init_pair(i, fg[index], bg[index])
            attr = c.color_pair(i)
        else:
            attr = c.A_REVERSE if name in ('selected','active','focus') or name.endswith('Header') else c.A_NORMAL
        if name in ('bold','focus','accent','card') or name.endswith(('Body','Header')):
            attr |= c.A_BOLD
        styles[name] = attr
    return styles


def row(text, style='text', action=None):
    return [(text, style, action)]


def paragraph(text, width, style='text', action=None):
    return [row(line, style, action) for line in wrap(text, width)]


class Tab:
    def __init__(self, screen):
        self.screen = screen
        self.api = Client()
        self.styles = colors()
        screen.bkgd(' ', self.styles['text'])
        screen.timeout(250)
        c.set_escdelay(30)
        c.curs_set(0)
        c.mouseinterval(0)
        c.mousemask(c.ALL_MOUSE_EVENTS)
        self.snap = self.plan = self.revision = None
        self.panel = 1
        self.index = self.pan = 0
        self.zoom = 1.0
        self.step = self.focus = self.modal = None
        self.offset = [0, 0, 0]
        self.message = self.error = ''
        self.poll_at = 0
        self.cache = None
        self.running = True

    def poll(self):
        self.poll_at = time.monotonic() + 1.5
        if self.revision and self.api.request('revision') == self.revision:
            return False
        snap = self.api.request('snapshot')
        if 'waiting' in snap:
            self.revision = self.plan = None
            self.message = snap['waiting']
            return True
        self.snap = snap
        self.plan, self.session = snap['plan'], snap['session']
        self.revision = dict(hash=snap['hash'], version=self.session['version'], error=None,
                             sentAt=(self.session.get('sent') or {}).get('at'), to=snap['origin']['to'])
        self.index = min(self.index, max(0, len(self.plan['views']) - 1))
        self.cache = self.focus = None
        self.message = self.error = ''
        return True

    def body(self):
        return dict(hash=self.snap['hash'], chosen=self.session['chosen'], comments=self.session['comments'])

    def save(self, **fields):
        self.api.request('draft', {**self.body(), **fields})
        self.session.update(fields)
        self.cache = None
        self.message = 'Draft saved'

    def select_view(self, index):
        if self.plan['views']:
            self.index = index % len(self.plan['views'])
            self.zoom = 1.0
            self.pan = self.offset[1] = 0
            self.step = self.focus = None
            self.panel = 1

    def center(self, w):
        if not self.plan['views']:
            return paragraph('No views. Press x for plan checks.', w, 'warn')
        v = self.plan['views'][self.index]
        diffs = (self.snap.get('diff') or {}).get('views', [])
        delta = next((d for d in diffs if d['id'] == v['id']), {})
        title = f"{v['kind'].upper()}  ·  {self.index + 1}/{len(self.plan['views'])}"
        rows = [row(fit(title, w-9), 'muted') + [(' ‹ ', 'card', ('prev',)), (' › ', 'card', ('next',))], []]
        rows += paragraph(v['title'] or v['heading'], w, 'bold')
        if delta.get('banner'):
            rows += paragraph(delta['banner'], w, 'warn')
        if v['prose']:
            rows += paragraph(v['prose'], w, 'muted')
        rows += [[], [(' + Comment ', 'card', ('comment',)), ('  ', 'text', None),
                      (' − ', 'card', ('zoom', -1)), (f' {self.zoom:.0%} ', 'card', ('zoom', 0)), (' + ', 'card', ('zoom', 1))], []]
        if not v.get('hits'):
            return rows + paragraph(v['source'] or 'No diagram in this view.', w, 'warn')
        if 'terminal' not in v:
            v['terminal'] = geometry(self.api.request(v['src']), v['hits']['regions'])
        pins = {n['target']['object']: i for i,n in enumerate(self.session['comments'],1)
                if n['target'].get('view') == v['id'] and 'object' in n['target']}
        touches = next((s['touches'] for s in self.plan['steps'] if s['id'] == self.step), [])
        key = (self.index, w, self.zoom, self.step)
        if self.cache is None or self.cache[0] != key:
            drawing = diagram(v, w, self.zoom, delta.get('marks', {}), pins, touches)
            limit = max((sum(cells(t) for t,_,_ in line) for line in drawing), default=0)
            self.cache = key, drawing, max(0, limit-w)
        _, drawing, limit = self.cache
        self.pan = min(self.pan, limit)
        if limit:
            rows.append(row(f'← → pan   {self.pan}/{limit}', 'dim'))
        self.graph = range(len(rows), len(rows) + len(drawing))
        return rows + drawing + [[], [('● new  ', 'good', None), ('● changed  ', 'warn', None), ('● removed', 'bad', None)]]

    def put(self, y, x, text, style='text', action=None, room=None):
        if not (0 <= y < self.h and 0 <= x < self.w):
            return
        size = min(self.w-x, room if room is not None else self.w)
        if size <= 0:
            return
        if not text.isprintable():
            text = clean(text)
        text = clip(text, 0, size)
        end = x + cells(text)
        if action and text:
            self.hits.append((y, x, end, action))
            if self.focus == action and not self.modal:
                style = 'focus'
        # ncurses reports ERR after successfully writing the lower-right cell.
        try:
            self.screen.addstr(y, x, text, self.styles[style])
        except c.error:
            if y != self.h-1 or end != self.w:
                raise

    def column(self, i, start, w, lines):
        self.columns[i] = (start, w)
        self.rows[i] = lines
        self.offset[i] = min(self.offset[i], max(0, len(lines)-self.height))
        for y, line in enumerate(lines[self.offset[i]:self.offset[i]+self.height], 1):
            x = -self.pan if i == 1 and y-1+self.offset[i] in self.graph else 0
            for text, style, action in line:
                n = cells(text)
                if x+n > 0:
                    self.put(y, start+max(x,0), clip(text,max(-x,0),w-max(x,0)),style,action)
                x += n
                if x >= w:
                    break
        if len(lines) > self.height:
            y = 1 + round((self.height-1) * self.offset[i]/(len(lines)-self.height))
            self.put(y, start+w, '┃', 'accent' if i == self.panel else 'dim')

    def draw(self):
        self.h, self.w = self.screen.getmaxyx()
        self.height = self.h-3
        self.screen.erase()
        self.hits, self.columns, self.rows = [], {}, {}
        self.graph = ()
        if self.h < 10 or self.w < 36:
            self.put(0,0,'Plan · enlarge pane to 36 × 10', 'warn')
        elif self.plan is None:
            x, y = max(2,(self.w-58)//2), self.h//2-2
            self.put(y,x,'Waiting for the plan', 'bold')
            self.put(y+2,x,'Ask your agent to write an Architect plan.', 'muted')
            self.put(y+3,x,self.message,'accent')
            self.put(y+5,x,'Watching the folder  ·  q close', 'dim')
        else:
            self.layout()
        if self.h >= 10 and self.w >= 36:
            self.put(self.h-1,self.w-10,' p Plans ','card',('plans',))
        if self.modal and self.h >= 10 and self.w >= 36:
            self.overlay()
        if self.error:
            self.put(self.h-1,0,fit(' '+self.error,self.w),'bad')
        self.screen.refresh()

    def layout(self):
        w = self.w
        session = self.session
        chosen, comments = session['chosen'], session['comments']
        tabs = [' Views ', ' Diagram ', f' Review {len(chosen)}/{len(self.plan["decisions"])} ']
        x = 1
        for i, label in enumerate(tabs):
            self.put(0,x,label,'selected' if i == self.panel else 'dim',('panel',i))
            x += len(label)+1
        self.put(0,x+1,fit(clean(self.plan['title']),max(0,w-x-3)),'muted')
        if w >= 104:
            a, b = min(32,w//5), min(46,w*28//100)
            for col in (a,w-b-1):
                for y in range(1,self.height+1):
                    self.put(y,col,'│','line')
            widths = [(0,1,a-2),(1,a+2,w-a-b-4),(2,w-b+1,b-2)]
        else:
            widths = [(self.panel,1,w-2)]
        for i,x,size in widths:
            lines = (left(self.snap,size,self.index) if i == 0 else self.center(size) if i == 1
                     else right(self.snap,size,self.step))
            self.column(i,x,size,lines)
        linked = self.snap['origin']['agent']
        action = 'Send review' if linked else 'Save review'
        if not chosen and not comments:
            action = 'Approve plan' if linked else 'Save approval'
            sent = session.get('sent')
            if sent and sent['version'] == session['version']:
                action = f"v{session['version']} " + ('sent' if sent['terminal'] else 'saved')
        label = f' r  {action} '
        issues = self.plan['issues']
        status = f'x {len(issues)} checks' if issues else 'x Checks pass'
        self.put(self.h-2,1,status,'warn' if issues else 'good',('checks',))
        self.put(self.h-2,len(status)+3,self.snap['origin']['label'],'muted',room=w-len(label)-len(status)-5)
        self.put(self.h-2,w-len(label)-1,label,'focus',('review',))
        helptext = 'Tab panel  ↑↓ move  Enter select  [ ] view  ←→ pan  + − zoom  c comment  ? help  q close'
        if w < 102:
            helptext = 'Tab panel  ? help  q close'
        self.put(self.h-1,1,clip(self.message or helptext,0,w-12),'accent' if self.message else 'dim')

    def scroll(self, delta, panel=None):
        p = self.panel if panel is None else panel
        self.offset[p] = max(0,self.offset[p]+delta)
        self.focus = None

    def move(self, direction):
        options = {}
        for y,line in enumerate(self.rows.get(self.panel, [])):
            x = 0
            for text,_,action in line:
                if action:
                    options.setdefault(action,(y,x))
                x += cells(text)
        if not options:
            self.scroll(direction)
            return
        items = list(options)
        if self.focus not in options:
            visible = [a for a,(y,_) in options.items() if self.offset[self.panel] <= y < self.offset[self.panel]+self.height]
            self.focus = (visible or items)[0 if direction>0 else -1]
        else:
            pos = items.index(self.focus)+direction
            if pos not in range(len(items)):
                self.scroll(3*direction)
                return
            self.focus = items[pos]
        y,x = options[self.focus]
        self.offset[self.panel] = max(0,min(y,max(self.offset[self.panel], y-self.height+2)))
        if self.panel == 1 and y in self.graph:
            self.pan = max(0,min(x,max(self.pan,x-self.columns[1][1]+12)))

    def note(self,target,idx=None):
        notes = self.session['comments']
        if idx is None:
            idx = next((i for i,n in enumerate(notes) if n['target']==target),None)
        self.text = notes[idx]['text'] if idx is not None else ''
        self.cursor = len(self.text)
        self.target, self.editing = target, idx
        self.dialog('edit',describe(self.plan,target),'')

    def activate(self,action):
        kind,*args = action
        if kind == 'plans':
            self.plans = self.api.request('plans')['plans']
            self.plan_index = next((i for i,plan in enumerate(self.plans) if plan['current']), 0)
            self.dialog('plans',f'Plans · {len(self.plans)}','')
        elif kind == 'plan':
            self.api.request('switch', {'file': self.plans[args[0]]['file']})
            self.modal = None
            self.poll_at = 0
            return
        elif kind == 'panel':
            self.panel, self.focus = args[0], None
        elif kind == 'view':
            self.select_view(args[0])
        elif kind in ('next','prev'):
            self.select_view(self.index+(1 if kind=='next' else -1))
        elif kind == 'zoom':
            self.zoom = min(3,max(.6,round(self.zoom+args[0]*.2,2))) if args[0] else 1
            self.pan = 0
        elif kind == 'choice':
            key,index = args
            choices = dict(self.session['chosen'])
            if choices.get(key)==index:
                del choices[key]
            else:
                choices[key] = index
            self.save(chosen=choices)
        elif kind == 'step':
            self.step = None if self.step==args[0] else args[0]
        elif kind == 'decision':
            self.note({'decision': args[0]})
        elif kind == 'stepnote':
            self.note({'step': args[0]})
        elif kind in ('edit','delete'):
            i = args[0]
            note = self.session['comments'][i]
            if kind=='delete':
                self.editing = i
                self.dialog('delete','Delete comment?',note['text'])
            else:
                self.note(note['target'],i)
        elif kind in ('object','comment') and self.plan['views']:
            v = self.plan['views'][self.index]
            target = {'view':v['id']}
            if kind=='object':
                r = next(r for r in v['hits']['regions'] if r['id']==args[0])
                target.update(object=r['id'],label=r['label'])
            self.note(target)
        elif kind=='checks':
            issues = self.plan['issues']
            self.dialog('read','Plan checks','\n\n'.join(f"{a['severity']} · {a.get('where','')}  {a['message']}" for a in issues) or 'Checks pass')
        elif kind=='review':
            result = self.api.request('preview',self.body())
            origin = self.snap['origin']
            self.to = origin['to']
            verb = 'Approve' if result['approval'] else 'Review'
            dest = f"Send to {origin['label']}" if origin['agent'] else 'Save locally only'
            errors = sum(i['severity']=='error' for i in self.plan['issues'])
            warning = f'Warning: {errors} errors in checks.\n\n' if errors else ''
            self.dialog('review',f'{verb} · {dest}',warning+result['message'])

    def dialog(self,kind,title,body):
        self.modal = kind
        self.title, self.content = title, body
        self.top = 0

    def overlay(self):
        self.hits.clear()
        width = min(78,self.w-6)
        height = min(10 if self.modal=='edit' else 26,self.h-4)
        if self.modal=='plans':
            height = min(height, max(1,len(self.plans))+6)
        x,y = (self.w-width)//2,(self.h-height)//2
        for i in range(height):
            self.put(y+i,x,' '*width,'card')
        w = width-4
        self.put(y+1,x+2,fit(self.title,w),'bold')
        if self.modal=='edit':
            lines = ['']
            for i,ch in enumerate(self.text+' '):
                if cells(lines[-1])+cells(ch)>w:
                    lines.append('')
                if i==self.cursor:
                    cy,cx = len(lines)-1,cells(lines[-1])
                if ch=='\n':
                    lines.append('')
                else:
                    lines[-1] += ch
            self.top = max(0,cy-height+6)
        elif self.modal=='plans':
            lines = self.plans
            visible = height-5
            self.top = max(0,min(self.plan_index,max(self.top,self.plan_index-visible+1),len(lines)-visible))
        else:
            lines = [s for paragraph in self.content.splitlines() for s in wrap(paragraph,w)]
            self.top = min(self.top,max(0,len(lines)-height+5))
        if self.modal=='plans' and not lines:
            self.put(y+3,x+2,'No plans found','muted')
        for i,s in enumerate(lines[self.top:self.top+height-5]):
            if self.modal=='plans':
                index = self.top+i
                marker = '● ' if s['current'] else '  '
                worktree = fit(clean(s['worktree']),w//3).rstrip()
                title = fit(clean(s['title']),w-cells(worktree)-5)
                text = f'{marker}{title} · {worktree}'
                self.put(y+3+i,x+2,text,'focus' if index==self.plan_index else 'text',('plan',index))
            else:
                self.put(y+3+i,x+2,fit(s,w),'text')
        if self.modal=='edit':
            self.put(y+3+cy-self.top,x+2+cx,self.text[self.cursor:self.cursor+1].replace('\n',' ') or ' ','focus')
        label = {'edit':' Enter Save ', 'delete':' y Delete ', 'review':' y Confirm '}.get(self.modal)
        self.put(y+height-1,x+1,' Esc Back ','muted',('cancel',))
        if label:
            self.put(y+height-1,x+width-len(label)-1,label,'focus',('confirm',))
        if width>48:
            hint = 'Ctrl+N newline' if self.modal=='edit' else '↑↓ select  Enter open' if self.modal=='plans' else '↑↓ scroll'
            self.put(y+height-1,x+14,hint,'muted')

    def confirm(self):
        if self.modal=='review':
            sent = self.api.request('send?to='+urllib.parse.quote(self.to,safe=''), self.body())
            self.modal = None
            self.revision = None
            self.poll()
            self.message = 'Sent to '+self.snap['origin']['label'] if sent['delivered'] else 'Saved to .architect/review.md'
        elif self.modal in ('edit','delete'):
            notes = self.session['comments'].copy()
            if self.modal=='delete':
                del notes[self.editing]
            else:
                if not self.text.strip():
                    raise PlanError('Type a comment, or press Esc to cancel.')
                note = {'target':self.target, 'text':self.text.strip()}
                if self.editing is None:
                    notes.append(note)
                else:
                    notes[self.editing] = note
            self.save(comments=notes)
        self.focus = self.modal = None

    def modal_key(self,k):
        if k=='\x1b':
            self.modal = None
            self.poll_at = 0
        elif self.modal=='plans':
            if k in ('\n','\r',c.KEY_ENTER) and self.plans:
                self.activate(('plan',self.plan_index))
            elif k in (c.KEY_UP,c.KEY_DOWN,c.KEY_NPAGE,c.KEY_PPAGE,'j','k') and self.plans:
                delta = {c.KEY_NPAGE:8,c.KEY_PPAGE:-8,c.KEY_UP:-1,'k':-1}.get(k,1)
                self.plan_index = max(0,min(len(self.plans)-1,self.plan_index+delta))
        elif self.modal!='edit':
            if k in ('y','Y') and self.modal!='read':
                self.confirm()
            elif k in (c.KEY_UP,c.KEY_DOWN,c.KEY_NPAGE,c.KEY_PPAGE,'j','k'):
                self.top = max(0,self.top+{c.KEY_NPAGE:8,c.KEY_PPAGE:-8,c.KEY_UP:-1,'k':-1}.get(k,1))
        elif k in ('\n','\r',c.KEY_ENTER):
            self.confirm()
        elif k in (c.KEY_LEFT,c.KEY_RIGHT):
            self.cursor = max(0,min(len(self.text),self.cursor+(1 if k==c.KEY_RIGHT else -1)))
        elif k in (c.KEY_HOME,'\x01'):
            self.cursor = 0
        elif k in (c.KEY_END,'\x05'):
            self.cursor = len(self.text)
        elif k in ('\b','\x7f',c.KEY_BACKSPACE) and self.cursor:
            self.cursor -= 1
            self.text = self.text[:self.cursor]+self.text[self.cursor+1:]
        elif k==c.KEY_DC:
            self.text = self.text[:self.cursor]+self.text[self.cursor+1:]
        elif isinstance(k,str) and (k.isprintable() or k=='\x0e') and len(self.text)<4000:
            self.text = self.text[:self.cursor]+('\n' if k=='\x0e' else k)+self.text[self.cursor:]
            self.cursor += 1

    def mouse(self):
        try:
            _,x,y,_,flags = c.getmouse()
        except c.error:
            return
        column = next((p for p,(start,w) in self.columns.items() if start-1<=x<=start+w),self.panel)
        if flags & (c.BUTTON4_PRESSED | c.BUTTON5_PRESSED):
            delta = -3 if flags & c.BUTTON4_PRESSED else 3
            if self.modal=='plans' and self.plans:
                self.plan_index = max(0,min(len(self.plans)-1,self.plan_index+delta))
            elif self.modal:
                self.top = max(0,self.top+delta)
            else:
                self.scroll(delta,column)
        elif flags & c.BUTTON1_PRESSED:
            if not self.modal and 0<y<self.h-2:
                self.panel = column
            self.focus = None
            for line,start,end,action in self.hits:
                if line==y and start<=x<end:
                    if action==('cancel',):
                        self.modal_key('\x1b')
                    elif action==('confirm',):
                        self.confirm()
                    else:
                        self.activate(action)
                    return

    def key(self,k):
        self.error = ''
        if k==c.KEY_RESIZE:
            return
        if k==c.KEY_MOUSE:
            self.mouse()
        elif self.modal:
            self.modal_key(k)
        elif k=='q':
            self.running = False
        elif k=='p' and self.w>=36 and self.h>=10:
            self.activate(('plans',))
        elif not self.plan or self.w<36 or self.h<10:
            return
        elif k in ('\t',c.KEY_BTAB):
            self.activate(('panel',(self.panel+(1 if k=='\t' else -1))%3))
        elif k in (c.KEY_UP,c.KEY_DOWN,'j','k'):
            self.move(-1 if k in (c.KEY_UP,'k') else 1)
        elif k in (c.KEY_LEFT,c.KEY_RIGHT):
            self.pan = max(0,self.pan+(-8 if k==c.KEY_LEFT else 8))
        elif k in (c.KEY_NPAGE,c.KEY_PPAGE):
            self.scroll((self.height-2)*(1 if k==c.KEY_NPAGE else -1))
        elif k in ('\n','\r',' ',c.KEY_ENTER) and self.focus:
            self.activate(self.focus)
        elif k in ('+','=','-','0'):
            self.activate(('zoom',{'-':-1,'0':0}.get(k,1)))
        elif k in ('[',']','r','c','x'):
            self.activate(({'[':'prev',']':'next','r':'review','c':'comment','x':'checks'}[k],))
        elif isinstance(k,str) and k in '123456789' and int(k)<=len(self.plan['views']):
            self.select_view(int(k)-1)
        elif k=='?':
            self.dialog('read','Architect · Controls',
                'Tab / Shift+Tab    Switch between Views, Diagram and Review.\n'
                '↑ ↓  or  j k    Select a control. Enter activates it.\n'
                'p    Choose a plan from this repository. Enter opens it; Esc cancels.\n'
                '1–9 or [ ]    Change view.  + / − / 0    Zoom or reset.\n'
                '← →    Pan the diagram. Page Up / Down or wheel scrolls each panel.\n\n'
                'Click a box, arrow or decision heading to comment. Click a step to see its details and comment.\n'
                'c    Comment on the view. Enter saves; Ctrl+N inserts a new line.\n'
                'x    Plan checks.  r    Review or approve. Only y or Confirm submits.\n'
                'Esc    Cancel a dialog.  q    Close Plan.')

    def run(self):
        redraw = True
        while self.running:
            try:
                if not self.modal and time.monotonic() >= self.poll_at:
                    redraw |= self.poll()
                if redraw:
                    redraw = False
                    self.draw()
                try:
                    k = self.screen.get_wch()
                except c.error:
                    continue
                redraw = True
                self.key(k)
            except (PlanError, ET.ParseError) as exc:
                self.error = clean(exc)
                self.revision = None
                self.poll_at = time.monotonic()+1.5
                if self.modal=='review':
                    self.modal = None
                if isinstance(exc, ET.ParseError) or not redraw:
                    self.plan = None
                self.draw()
                redraw = False


if __name__ == '__main__':
    if c.has_extended_color_support() and os.environ.get('TERM') == 'xterm-256color':
        try:
            c.setupterm('xterm-direct')
        except c.error:
            pass
        else:
            os.environ['TERM'] = 'xterm-direct'
    try:
        c.wrapper(lambda screen: Tab(screen).run())
    except KeyboardInterrupt:
        pass
