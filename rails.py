"""Plan navigation and review rows for the terminal host."""
from tui_text import cells, clean, fit, wrap


def describe(plan, target):
    if not target:
        return 'The plan'
    if 'step' in target:
        key, items, field = target['step'], plan['steps'], 'title'
        name = f'Step {key}'
    elif 'decision' in target:
        key, items, field = target['decision'], plan['decisions'], 'question'
        name = key
    else:
        key, items, field = target['view'], plan['views'], 'title'
        if target.get('object'):
            return clean(f"{key} · {target.get('label') or target['object']}")
        name = key
    item = next((x for x in items if x['id'] == key), None)
    title = item and (item.get(field) or item.get('heading'))
    return clean(f'{name} · {title}' if title else name)


def _section(rows, name, count):
    if rows:
        rows.append([])
    rows.append([(name, 'bold', None), (f'  {count}', 'muted', None)])


def _block(rows, width, text, style, action=None, prefix='', badge='', badge_style='muted'):
    """Hanging indent; keep a trailing badge on the last line when it fits."""
    indent = cells(prefix)
    lines = wrap(text, width - indent)
    if badge:
        badge = clean(badge)
        space = cells(badge) + 1
        inline = cells(lines[-1]) + indent + space <= width
    for i, line in enumerate(lines):
        label = (prefix if not i else ' ' * indent) + line
        if badge and inline and i == len(lines) - 1:
            rows.append([(fit(label, width - space), style, action), (' ' + badge, badge_style, action)])
        else:
            rows.append([(fit(label, width) if action else label, style, action)])
    if badge and not inline:
        for line in wrap(badge, width):
            rows.append([(' ' * (width - cells(line)), style, action), (line, badge_style, action)])


def left(snapshot, width, index):
    plan, session = snapshot['plan'], snapshot['session']
    version, sent = session['version'], session.get('sent')
    rows = []
    since = f"since v{sent['version']}" if sent and version > sent['version'] else ''
    _block(rows, width, f'Plan v{version}', 'accent', badge=since)
    _block(rows, width, plan['title'], 'bold')
    if plan.get('goal'):
        _block(rows, width, plan['goal'], 'muted')

    diff = snapshot.get('diff') or {}
    changes = {v['id']: v['status'] for v in diff.get('views', []) if v['status'] != 'unchanged'}
    _section(rows, 'Views', len(plan['views']))
    for i, view in enumerate(plan['views']):
        action = ('view', i)
        status = changes.get(view['id'], '')
        number = f' {i + 1} '
        _block(rows, width, view['kind'], 'active' if i == index else 'muted', action,
               number, status, 'good' if status == 'new' else 'warn')
        if view.get('title'):
            _block(rows, width, view['title'], 'active' if i == index else 'text', action, ' ' * len(number))
    for key, status in changes.items():
        if status == 'removed':
            _block(rows, width, f'{key} removed', 'bad')
    for group in ('decisions', 'steps'):
        for status, style in [('added', 'good'), ('changed', 'warn'), ('removed', 'bad')]:
            ids = diff.get(group, {}).get(status)
            if ids:
                _block(rows, width, f"{group.capitalize()} {status}: {', '.join(map(str, ids))}", style)

    rows.append([])
    _block(rows, width, snapshot.get('pathLabel') or snapshot['planPath'], 'dim')
    return rows


def right(snapshot, width, step):
    plan, session = snapshot['plan'], snapshot['session']
    chosen, comments = session['chosen'], session['comments']
    rows = []
    if plan['decisions']:
        _section(rows, 'Decisions', f"{len(chosen)}/{len(plan['decisions'])}")
    for i, decision in enumerate(plan['decisions']):
        if i:
            rows.append([])
        key = decision['id']
        _block(rows, width, decision['question'], 'card', ('decision', key), f' {key} ')
        for j, option in enumerate(decision['options']):
            on = chosen.get(key) == j
            _block(rows, width, option['text'], 'active' if on else 'text', ('choice', key, j),
                   ' ● ' if on else ' ○ ', 'recommended' if option.get('recommended') else '', 'good')
        if decision.get('context'):
            _block(rows, width, decision['context'], 'muted')

    _section(rows, 'Comments', len(comments))
    if not comments:
        _block(rows, width, 'Select a box, arrow or decision to comment, or expand a step.', 'dim')
    for i, comment in enumerate(comments):
        edit = ('edit', i)
        _block(rows, width, describe(plan, comment.get('target')), 'accent', edit, f'#{i + 1} ')
        for line in comment['text'].splitlines():
            _block(rows, width, line, 'card', edit, ' ')
        rows.append([(' Edit ', 'accent', edit), ('  ', 'text', None), (' Delete ', 'bad', ('delete', i))])

    _section(rows, 'Steps', len(plan['steps']))
    for item in plan['steps']:
        key = item['id']
        expanded = key == step
        action = ('step', key)
        pr = f"PR {item['pr']}" if item.get('pr') else ''
        _block(rows, width, item['title'], 'active' if expanded else 'text', action,
               f"{'▾' if expanded else '▸'} {key} ", pr, 'card')
        if not expanded:
            continue
        if item.get('detail'):
            _block(rows, width, item['detail'], 'muted', prefix='  ')
        if item['depends']:
            _block(rows, width, 'Depends on: ' + ', '.join(map(str, item['depends'])), 'muted', prefix='  ')
        if item['touches']:
            _block(rows, width, 'Touches: ' + ', '.join(item['touches']), 'accent', prefix='  ')
        _block(rows, width, 'Comment on step', 'card', ('stepnote', key), ' + ')

    if plan['risks']:
        _section(rows, 'Risks', len(plan['risks']))
        for risk in plan['risks']:
            _block(rows, width, risk['text'], 'muted', prefix='• ')
    return rows
