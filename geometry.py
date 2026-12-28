"""Recover the terminal drawing details not included in Architect's SVG hit boxes."""
import base64
import binascii
import html
import re
import xml.etree.ElementTree as ET


def polyline(path):
    # D2 emits absolute M/L segments and cubic Bezier curves for dagre edges.
    points = []
    for cmd, coords in re.findall(r'([MLC])([^A-Za-z]*)', path):
        values = [float(v) for v in re.findall(r'-?\d+(?:\.\d+)?', coords)]
        pairs = list(zip(values[::2], values[1::2]))
        if cmd != 'C':
            points.extend(pairs)
            continue
        for i in range(0, len(pairs) - 2, 3):
            if not points:
                break
            axes = tuple(zip(points[-1], *pairs[i:i+3]))
            for k in range(1, 9):
                t = k / 8
                u = 1 - t
                points.append(tuple(u**3*a + 3*u*u*t*b + 3*u*t*t*c + t**3*d for a,b,c,d in axes))
    return points


def geometry(svg, regions):
    ids = {r['id'] for r in regions}
    result = {}
    for group in ET.fromstring(svg).iterfind('.//{*}g[@class]'):
        name = group.get('class').split(' ', 1)[0]
        try:
            key = html.unescape(base64.b64decode(name, validate=True).decode())
        except (ValueError, binascii.Error):
            continue
        if key not in ids:
            continue
        item = result[key] = {}
        lines = item['lines'] = []
        table = group.find('.//{*}rect[@class="class_header"]') is not None
        rows = {}
        for text in group.iterfind('.//{*}text'):
            if table and lines:
                # D2 gives field, type and optional constraint separate text nodes.
                row = rows.setdefault(text.get('y'), ['', '', ''])
                classes = text.get('class', '').split()
                col = 2 if 'fill-AA2' in classes else 1 if 'fill-N2' in classes else 0
                row[col] = ''.join(text.itertext()).strip()
            else:
                spans = text.findall('{*}tspan')
                lines.extend(''.join(part.itertext()).strip() for part in spans or [text])
        if table:
            item['table'] = list(rows.values())
        for path in group.iterfind('.//{*}path'):
            if 'connection' not in path.get('class', '').split():
                continue
            item['points'] = polyline(path.get('d', ''))
            start, end = path.get('marker-start'), path.get('marker-end')
            item['arrow'] = ('<->' if end else '<-') if start else ('->' if end else '--')
            break
    return result
