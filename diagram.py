"""Project D2's SVG geometry onto the terminal's character grid."""
import re
from itertools import groupby, pairwise
from math import ceil, isfinite

from tui_text import cells, clean, fit, wrap


_BLANK = (' ', 'text', None)
_COLORS = {'new': 'good', 'changed': 'warn', 'removed': 'bad'}
_ARROWS = {(1, 0): '▶', (-1, 0): '◀', (0, 1): '▼', (0, -1): '▲'}
_CORNERS = {(-1, -1): '╯', (1, -1): '╰', (-1, 1): '╮', (1, 1): '╭'}


def _text(row, x, text, style, action):
    # Reserve continuation cells, including the second half of wide characters.
    size = cells(text)
    if size:
        row[x] = (text, style, action)
        row[x+1:x+size] = [('', style, action)] * (size - 1)


def _runs(grid, width):
    bounds = []
    for row in grid:
        start = next((i for i, cell in enumerate(row) if cell != _BLANK), None)
        end = len(row)
        if start is not None:
            while row[end - 1] == _BLANK:
                end -= 1
        bounds.append(None if start is None else (start, end))
    if not any(bounds):
        return []
    left = min(b[0] for b in bounds if b)
    right = max(b[1] for b in bounds if b)
    margin = max(0, (width - (right - left)) // 2)
    rows = []
    for row, bound in zip(grid, bounds):
        if not bound:
            if rows:
                rows.append([])
            continue
        start, end = bound
        pad = start - left + margin
        runs = [(' ' * pad, 'text', None)] if pad else []
        for (style, action), group in groupby(row[start:end], key=lambda c: c[1:]):
            runs.append((''.join(c[0] for c in group), style, action))
        rows.append(runs)
    while not rows[-1]:
        rows.pop()
    return rows


def _fallback(edge, shapes):
    # Without SVG paths, undo parseHits' six-unit edge padding and orient by the endpoints.
    b = edge['box']
    x, y = b['x'] + b['w'] / 2, b['y'] + b['h'] / 2
    dx, dy = max(0, b['w'] / 2 - 6), max(0, b['h'] / 2 - 6)
    match = re.fullmatch(r'(.*?)\((.+?) (<->|->|<-|--) (.*)\)\[\d+\]', edge['id'])
    arrow = '--' if edge['kind'] == 'lifeline' else '->'
    if match:
        scope, source, arrow, target = match.groups()
        a, z = shapes.get(scope + source), shapes.get(scope + target)
        if a and z:
            if a['x'] + a['w'] / 2 > z['x'] + z['w'] / 2:
                dx = -dx
            if a['y'] + a['h'] / 2 > z['y'] + z['h'] / 2:
                dy = -dy
    return [(x - dx, y - dy), (x, y), (x + dx, y + dy)], arrow


def _path(points, horizontal):
    """Keep D2 bends, but snap a simple curve to one elbow pair instead of a staircase."""
    x0, y0 = points[0]
    x1, y1 = points[-1]
    dx, dy = x1 - x0, y1 - y0
    if dx and dy and any(a != b and c != d for (a, c), (b, d) in pairwise(points)):
        # A long return path may bend around other nodes. Keep its outermost lane.
        if horizontal:
            points = [(y, x) for x, y in points]
        a, b = points[0]
        z, end = points[-1]
        low, high = min(a, z), max(a, z)
        outside = max((x for x, _ in points), key=lambda x: max(low - x, x - high))
        if outside < low - 1 or outside > high + 1:
            t = (end - b) // 4
            bends = [(a, b+t), (outside, b+t), (outside, end-t), (z, end-t)]
        else:
            mid = (b + end) // 2
            bends = [(a, mid), (z, mid)]
        points = [(a, b), *bends, (z, end)]
        if horizontal:
            points = [(y, x) for x, y in points]
    x, y = points[0]
    yield x, y
    for tx, ty in points[1:]:
        while x != tx or y != ty:
            if x != tx:
                x += 1 if x < tx else -1
                yield x, y
            if y != ty:
                y += 1 if y < ty else -1
                yield x, y


def _stroke(path, i, dashed):
    x, y = path[i]
    a, b = path[max(i - 1, 0)]
    c, d = path[min(i + 1, len(path) - 1)]
    if a == c:
        return '┊' if dashed else '│'
    if b == d:
        return '┄' if dashed else '─'
    return _CORNERS[a + c - 2*x, b + d - 2*y]


def _connect(grid, path, arrow, action, style, dashed, shapes, containers):
    first = last = None
    for i, (x, y) in enumerate(path):
        ch, _, owner = grid[y][x]
        if owner and owner[1] in shapes and not (owner[1] in containers and ch in ' ─│┄┊'):
            continue
        stroke = _stroke(path, i, dashed)
        if (ch in '│┊' and stroke in '─┄') or (ch in '─┄' and stroke in '│┊'):
            stroke = '┼'
        grid[y][x] = (stroke, style, action)
        if first is None:
            first = i
        last = i
    if first is None or len(path) < 2:
        return
    for marker, i, step in (('<', first, -1), ('>', last, 1)):
        if marker not in arrow:
            continue
        x, y = path[i]
        if 0 <= i + step < len(path):
            a, b = path[i + step]
            head = _ARROWS[a - x, b - y]
        else:
            a, b = path[i - step]
            head = _ARROWS[x - a, y - b]
        grid[y][x] = (head, style, action)


def _label_lines(label, width):
    """Prefer a balanced pair of lines over a single trailing word."""
    if cells(label) <= width:
        return [label]
    middle = len(label) // 2
    split = min((i for i, ch in enumerate(label) if ch == ' '),
                key=lambda i: abs(i-middle), default=None)
    if split is not None and max(cells(label[:split]), cells(label[split+1:])) <= width:
        return [label[:split], label[split+1:]]
    return wrap(label, width)


def _caption(grid, x, y, label, style, action, horizontal, containers, lifelines):
    # Keep arrowheads and adjacent objects legible; stagger labels on crowded branches.
    cols = len(grid[0])
    def free(cell):
        ch, _, item = cell
        return (not item or item == action and ch in '│─┄┊'
                or ch == ' ' and item[1] in containers or ch == '┊' and item[1] in lifelines)

    size = min(cells(label) + 2, cols)
    best = None
    for dy in ((-1, 1, 0, -2, 2) if horizontal else (0, 1, -1, 2, -2)):
        if not 0 <= y + dy < len(grid):
            continue
        row = grid[y+dy]
        for center in (x, x-3, x+3):
            if not 0 <= center < cols or not free(row[center]):
                continue
            left, right = center, center+1
            while left > max(0, center-size) and free(row[left-1]):
                left -= 1
            while right < min(cols, center+size) and free(row[right]):
                right += 1
            if right-left >= size:
                pos = max(left, min(right-size, x-size//2))
                _text(row, pos, ' '+fit(label, size-2)+' ', style, action)
                return
            if right-left >= 4 and (not best or right-left > best[0]):
                best = (right-left, y+dy, left)
    if best:
        width, first, left = best
        parts = _label_lines(label, width-2)
        if len(parts) == 2:
            for top in (first, first-1):
                if top < 0 or top+1 >= len(grid):
                    continue
                for start in (left, left+width-max(map(cells,parts))-2):
                    if all(free(grid[top+j][i]) for j, part in enumerate(parts)
                           for i in range(start, start+cells(part)+2)):
                        for j, part in enumerate(parts):
                            _text(grid[top+j], start, f' {part} ', style, action)
                        return
        _text(grid[first], left, ' '+fit(label, width-2)+' ', style, action)


def _table(grid, x, y, w, title, rows, widths, style, action):
    header = 'focus' if style == 'accent' else style+'Header' if style else 'card'
    _text(grid[y+1], x+1, fit(' '+title, w-2), header, action)
    for i, fields in enumerate(rows):
        line = grid[y+3+i]
        start = x+2
        for field, size, color in zip(fields, widths, ('field','datatype','constraint')):
            if not size:
                continue
            if field:
                _text(line, start, field, color, action)
            start += size+2


def diagram(view, width, zoom, marks, pins, touches):
    hits = view.get('hits') or {}
    regions = hits.get('regions') or []
    if not regions or len(regions) > 1024:
        return []
    terminal = view.get('terminal') or {}
    shapes = {r['id']: r['box'] for r in regions if r['kind'] == 'shape'}
    containers = {key.rpartition('.')[0] for key in shapes if '.' in key}
    boxes = [r['box'] for r in regions]
    if any(not isinstance(v, (int, float)) or not isfinite(v) or abs(v) > 10**7
           for b in boxes for v in b.values()):
        return []
    x0 = min(b['x'] for b in boxes)
    y0 = min(b['y'] for b in boxes)
    span = max(b['x'] + b['w'] for b in boxes) - x0
    height = max(b['y'] + b['h'] for b in boxes) - y0
    # Trim D2's page margin. Below a legible scale let the host pan instead.
    lifelines = {r['id'] for r in regions if r['kind'] == 'lifeline'}
    sx = zoom * max(1/10.5 if lifelines else 1/10, min(1/7.5, (width - 3) / max(1, span)))
    sy = max(1/30, zoom / 20)
    if any('table' in detail for detail in terminal.values()):
        # Text columns cannot shrink below one cell per character.
        sx, sy = max(sx, 1/10), max(sy, 1/20)
    # Keep participant headers compact; allow a second caption line between messages.
    header = min((r['box']['y'] - y0 for r in regions if r['kind'] == 'lifeline'), default=height)
    step = max(1/16, zoom/15) if lifelines else sy

    def vertical(y):
        return round(min(y, header)*sy + max(0, y-header)*step)

    cols, rows = ceil(span * sx) + 25, vertical(height) + 6
    if cols > 3000 or rows > 3000 or cols * rows > 400_000:
        return []
    grid = [[_BLANK] * cols for _ in range(rows)]

    def project(x, y):
        return (min(cols - 1, max(0, round((x - x0) * sx) + 12)),
                min(rows - 1, max(0, vertical(y - y0) + 2)))

    def order(r):
        if r['kind'] == 'shape':
            return 0, -r['box']['w'] * r['box']['h']
        return (1 if r['kind'] == 'lifeline' else 2), 0

    captions = []
    budget = 1_000_000
    for region in sorted(regions, key=order):
        key, b = region['id'], region['box']
        action = ('object', key)
        detail = terminal.get(key, {})
        classes = region.get('classes', [])
        status = next((name for name in classes if name in _COLORS), marks.get(key))
        touched = key in touches
        color = _COLORS.get(status, 'accent' if touched else None)
        pin = f'#{pins[key]}' if key in pins else ''
        mark = marks.get(key, '')
        lines = detail.get('lines') or [region.get('label') or '']
        if len(lines) > 512 or sum(map(len, lines)) > 32768:
            return []
        lines = [clean(s) for s in lines]
        if region['kind'] == 'shape':
            group = key in containers
            table = detail.get('table')
            store = 'store' in classes and not group
            queue = 'queue' in classes and not group
            person = 'person' in classes and not group
            if not lines[0]:
                lines[0] = clean(key.rsplit('.', 1)[-1])
            cx, cy = project(b['x'] + b['w']/2, b['y'] + b['h']/2)
            w = round(b['w'] * sx) + 1
            if table is not None:
                if len(table) > 512:
                    return []
                table = [[clean(field) for field in row] for row in table]
                widths = [max(map(cells, column)) for column in zip(*table)]
                required = sum(size + 2 for size in widths if size) + 2
                w = max(w, required, cells(lines[0])+4)
                h = 4 + len(table)
            else:
                padding = 8 if queue else 4
                if lifelines and not group:
                    padding = 6 if queue else 2
                    w -= 2
                w = max(w, min(w+6, max(map(cells, lines)) + padding))
                w = max(w, padding + 4)
                if not group:
                    lines = [part for line in lines for part in wrap(line, w-padding)]
                top = vertical(b['y']-y0)
                h = max(vertical(b['y']-y0+b['h']) - top + 1, len(lines)+2+int(store)+2*int(person))
            w = max(w, len(pin) + 6)
            if w > cols or h > rows:
                return []
            budget -= w * h
            if budget < 0:
                return []
            x = max(0, min(cols - w, cx - w // 2))
            y = max(0, min(rows - h, cy - h // 2))
            if 'external' in classes and not color:
                color = 'external'
            edge = color or ('line' if group else 'accent')
            fill = 'active' if touched else ('text' if group else 'body')
            dashed = 'external' in classes or status == 'removed'
            bar, side = ('┄', '┊') if dashed else ('─', '│')
            corners = '┌┐└┘' if table is not None else '╭╮╰╯'
            for i in range(h):
                if store and i in (0, 1, h-1):
                    # Two rows of braille form an oval without requiring a graphics protocol.
                    rim = '⡠⠔⠊' + '⠉'*(w-6) + '⠑⠢⢄' if i == 0 else '⠑⠢⢄' + '⣀'*(w-6) + '⡠⠔⠊'
                    grid[y+i][x:x+w] = [(ch, edge, action) for ch in rim]
                    continue
                if i == 0 or i == h - 1 or (table is not None and i == 2):
                    a, z = corners[:2] if not i else corners[2:] if i == h - 1 else '├┤'
                    body = [(bar, edge, action)] * (w - 2)
                else:
                    a = z = side
                    body = [(' ', fill, action)] * (w - 2)
                    if queue:
                        body[1] = body[-2] = (side, edge, action)
                if queue and i in (0, h-1):
                    body[1] = body[-2] = ('┬' if not i else '┴', edge, action)
                grid[y+i][x:x+w] = [(a, edge, action), *body, (z, edge, action)]
            if pin:
                _text(grid[y], x + w - len(pin) - 2, pin, 'selected', action)
            room = w - 4 - (len(pin) + 1 if pin else 0)
            if group:
                _text(grid[y], x + 2, fit(lines[0], room).rstrip(), color or 'bold', action)
            elif table is not None:
                _table(grid, x, y, w, lines[0], table, widths, color, action)
            else:
                start = y + (h + int(store) - len(lines) - 2*int(person)) // 2
                if person:
                    _text(grid[start], x+w//2, '●', edge, action)
                    _text(grid[start+1], x+w//2-2, '╭─┴─╮', edge, action)
                    start += 2
                for i, line in enumerate(lines):
                    style = color+'Body' if color and not touched else fill
                    _text(grid[start+i], x+(w-cells(line))//2, line, style, action)
            if mark:
                target = grid[y + h - 1] if group else grid[y]
                badge = mark if len(mark) <= room else ('+' if mark == 'new' else '~')
                if group or room > 0:
                    _text(target, x + 2, badge, _COLORS[mark], action)
            continue

        points, arrow = detail.get('points'), detail.get('arrow')
        if not points or not arrow:
            fallback, direction = _fallback(region, shapes)
            points, arrow = points or fallback, arrow or direction
        if len(points) > 8192:
            return []
        horizontal = b['w'] > b['h']
        if horizontal and len(points) > 2:
            # Use the approach to the target, not the aspect ratio of a wide branch.
            (ax, ay), (bx, by) = points[-2:]
            horizontal = abs(bx-ax) > abs(by-ay)
        points = [project(x, y) for x, y in points]
        budget -= 1 + sum(abs(x - a) + abs(y - b) for (a, b), (x, y) in pairwise(points))
        if budget < 0:
            return []
        path = list(_path(points, horizontal))
        life = region['kind'] == 'lifeline'
        if lifelines and not life and b['h'] <= 14 and len(path) > 2:
            # Sequence messages sit between lifelines, never on top of them.
            if grid[path[0][1]][path[0][0]][0] == '┊':
                path.pop(0)
            if grid[path[-1][1]][path[-1][0]][0] == '┊':
                path.pop()
        stroke = 'active' if touched else color or ('dim' if life else 'accent')
        _connect(grid, path, arrow, action, stroke, life or status == 'removed', shapes, containers)
        label = ' '.join(s for s in (pin, mark, *lines) if s)
        if label:
            box = region.get('labelBox')
            x, y = project(box['x'] + box['w']/2, box['y'] + box['h']/2) if box else path[len(path)//2]
            style = 'active' if touched else color or 'muted'
            if lifelines and b['h'] <= 14:
                x = (path[0][0] + path[-1][0]) // 2
                lines = _label_lines(label, max(8, len(path)-2))
                for i, line in enumerate(lines):
                    captions.append((x, path[0][1]-len(lines)+i, line, style, action, False))
            elif len(lines) > 1:
                lines[0] = ' '.join(s for s in (pin, mark, lines[0]) if s)
                for i, line in enumerate(lines):
                    captions.append((x, y+i-len(lines)//2, line, style, action, False))
            else:
                captions.append((x, y, label, style, action, b['h'] <= 14))
    for caption in captions:
        _caption(grid, *caption, containers, lifelines)
    return _runs(grid, width)
