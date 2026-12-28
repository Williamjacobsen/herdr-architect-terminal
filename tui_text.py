"""Text sizing for the terminal grid. Never pass plan control characters to curses."""
import unicodedata
from functools import lru_cache


def clean(text):
    return ' '.join(''.join(ch if ch.isprintable() else ' ' for ch in str(text or '')).split())


@lru_cache(maxsize=1024)
def width(ch):
    if unicodedata.category(ch) in ('Mn', 'Me', 'Cf'):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1


def cells(text):
    return len(text) if text.isascii() else sum(map(width, text))


def clip(text, start, size):
    if start <= 0 and size >= len(text) * 2:
        return text
    if text.isascii():
        return text[start:start + size]
    result = []
    pos = 0
    for ch in text:
        w = width(ch)
        if pos + w > start + size:
            break
        if pos >= start and (w or result):
            result.append(ch)
        elif pos < start < pos + w:
            result.append(' ')
        pos += w
    return ''.join(result)


def fit(text, width):
    if width <= 0:
        return ''
    text = clean(text) if not isinstance(text, str) or not text.isprintable() else text
    if cells(text) > width:
        text = clip(text, 0, width - 1) + '…'
    return text + ' ' * (width - cells(text))


def wrap(text, width):
    width = max(1, width)
    lines = []
    line = ''
    for word in clean(text).split():
        if line and cells(line) + 1 + cells(word) > width:
            lines.append(line)
            line = ''
        while len(word) > width // 2 and cells(word[:width + 1]) > width:
            part = clip(word, 0, width) or word[:1]
            lines.append(part)
            word = word[len(part):]
        line = f'{line} {word}' if line else word
    return lines + ([line] if line or not lines else [])
