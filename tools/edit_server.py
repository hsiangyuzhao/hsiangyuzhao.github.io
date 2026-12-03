"""Local server for editing the visible text of static HTML pages in place.

Serves the repository root like ``python3 -m http.server``. Opening any page
with an ``edit`` query parameter (``/page.html?edit``) injects the in-page
editor (``tools/editor.js``), which posts changed text blocks to
``/__editor/save``. The server writes them back into the source file.

Each edit names a leaf text block by its tag, its original inner HTML, and its
position among all elements with that same tag and inner HTML. The server
re-finds that exact text in the source and replaces only its inner part. If
any edit's match count differs from what the browser saw, the whole save is
rejected and nothing is written: an ambiguous match would silently corrupt
the page.

Usage:
    python3 tools/edit_server.py [port]   # default port 8767
"""

import argparse
import functools
import http.server
import json
import os
import re
import tempfile
import threading
import urllib.parse

REPO_ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), '..'))
EDITOR_JS = os.path.join(REPO_ROOT, 'tools', 'editor.js')
EDITOR_TAG = '<script src="/__editor/editor.js"></script>'
UNIT_TAGS = frozenset({'p', 'h1', 'h2', 'h3', 'li', 'time'})
HOST = '127.0.0.1'

# One user, but the threading server could interleave two saves of one file.
_SAVE_LOCK = threading.Lock()


class SaveError(Exception):
    """A save request that is rejected as a whole; nothing was written."""


def resolve_html_path(url_path):
    """Maps a URL path to an existing .html file inside the repository.

    Args:
        url_path: Path component of a URL, e.g. '/design-variants/b3/'.

    Returns:
        The absolute real path of the file.

    Raises:
        SaveError: The path leaves the repository or is not an existing .html
            file.
    """
    relative = urllib.parse.unquote(url_path).lstrip('/')
    path = os.path.realpath(os.path.join(REPO_ROOT, relative))
    if os.path.commonpath([path, REPO_ROOT]) != REPO_ROOT:
        raise SaveError(f'Path is outside the repository: {url_path}')
    if os.path.isdir(path):
        path = os.path.join(path, 'index.html')
    if not path.endswith('.html') or not os.path.isfile(path):
        raise SaveError(
            f'Not an existing .html file in the repository: {url_path}')
    return path


def _validate_edit(edit):
    """Checks the shape of one edit from the request body."""
    if not isinstance(edit, dict):
        raise SaveError('Each edit must be an object.')
    if edit.get('tag') not in UNIT_TAGS:
        raise SaveError(f'Unsupported tag: {edit.get("tag")!r}')
    for key in ('original', 'html'):
        if not isinstance(edit.get(key), str):
            raise SaveError(f'Edit field {key!r} must be a string.')
    for key in ('occurrence', 'total'):
        value = edit.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise SaveError(
                f'Edit field {key!r} must be a non-negative integer.')
    if not edit['occurrence'] < edit['total']:
        raise SaveError('Edit field "occurrence" must be smaller than "total".')


def apply_edits(source, edits):
    """Replaces the inner HTML of the targeted elements in the source text.

    Every edit is located against the unmodified source; replacements are then
    applied from the end of the text backwards so earlier offsets stay valid.

    Args:
        source: The full source text of the page.
        edits: Edit dicts with keys tag, original, occurrence, total and html.

    Returns:
        The new source text.

    Raises:
        SaveError: An edit does not match exactly `total` times, or two edits
            target the same element.
    """
    spans = []
    for edit in edits:
        _validate_edit(edit)
        tag, original = edit['tag'], edit['original']
        pattern = re.compile(
            f'(<{tag}(?:\\s[^>]*)?>)' + re.escape(original) + f'(</{tag}>)')
        matches = list(pattern.finditer(source))
        if len(matches) != edit['total']:
            raise SaveError(
                f'<{tag}> "{original[:80]}" occurs {len(matches)} time(s) in '
                f'the source, but the page showed {edit["total"]}. '
                'Reload and retry; nothing was saved.')
        match = matches[edit['occurrence']]
        spans.append((match.end(1), match.start(2), edit['html'], original))

    spans.sort(key=lambda span: span[0])
    for previous, current in zip(spans, spans[1:]):
        if current[0] < previous[1] or current[0] == previous[0]:
            raise SaveError(
                f'Two edits target the same text: "{current[3][:80]}". '
                'Nothing was saved.')

    for start, end, html, _ in reversed(spans):
        source = source[:start] + html + source[end:]
    return source


def write_atomically(path, text):
    """Writes text to path via a temporary file in the same directory."""
    fd, temp_path = tempfile.mkstemp(
        dir=os.path.dirname(path), prefix='.edit-', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as handle:
            handle.write(text)
        os.chmod(temp_path, os.stat(path).st_mode & 0o777)
        os.replace(temp_path, path)
    except BaseException:
        os.unlink(temp_path)
        raise


class EditorHandler(http.server.SimpleHTTPRequestHandler):
    """Static file handler with editor injection and a save endpoint."""

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == '/__editor/editor.js':
            with open(EDITOR_JS, 'rb') as handle:
                self._send_bytes(
                    200, handle.read(), 'text/javascript; charset=utf-8')
            return
        if 'edit' in urllib.parse.parse_qs(url.query, keep_blank_values=True):
            try:
                path = resolve_html_path(url.path)
            except SaveError:
                path = None  # Not a page: plain static serving below.
            if path:
                self._send_page_with_editor(path)
                return
        super().do_GET()

    def do_POST(self):
        if urllib.parse.urlsplit(self.path).path != '/__editor/save':
            self._send_json(404, {'error': 'Unknown endpoint.'})
            return
        try:
            self._check_same_origin()
            result = self._save(self._read_json_body())
        except SaveError as error:
            self._send_json(400, {'error': str(error)})
            return
        self._send_json(200, result)

    def _send_page_with_editor(self, path):
        with open(path, encoding='utf-8', newline='') as handle:
            page = handle.read()
        position = page.lower().rfind('</body>')
        if position == -1:
            # Browsers parse trailing content as part of the body anyway.
            position = len(page)
        page = page[:position] + EDITOR_TAG + page[position:]
        self._send_bytes(200, page.encode('utf-8'), 'text/html; charset=utf-8')

    def _check_same_origin(self):
        """Rejects requests that a different website could have triggered."""
        port = self.server.server_address[1]
        allowed_hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}
        if self.headers.get('Host') not in allowed_hosts:
            raise SaveError('Unexpected Host header.')
        origin = self.headers.get('Origin')
        allowed_origins = {f'http://{host}' for host in allowed_hosts}
        if origin is not None and origin not in allowed_origins:
            raise SaveError(f'Cross-origin save refused: {origin}')
        # A JSON content type forces a CORS preflight, which this server never
        # answers, so pages on other origins cannot post here.
        content_type = self.headers.get('Content-Type', '')
        if content_type.split(';')[0].strip() != 'application/json':
            raise SaveError('Content-Type must be application/json.')

    def _read_json_body(self):
        length = int(self.headers.get('Content-Length', 0))
        try:
            request = json.loads(self.rfile.read(length).decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise SaveError(f'Request body is not valid JSON: {error}') from error
        if not isinstance(request, dict):
            raise SaveError('Request body must be a JSON object.')
        return request

    def _save(self, request):
        if not isinstance(request.get('path'), str):
            raise SaveError('Field "path" must be a string.')
        edits = request.get('edits')
        if not isinstance(edits, list) or not edits:
            raise SaveError('Field "edits" must be a non-empty list.')
        dry_run = request.get('dry_run', False)
        if not isinstance(dry_run, bool):
            raise SaveError('Field "dry_run" must be a boolean.')

        path = resolve_html_path(request['path'])
        with _SAVE_LOCK:
            with open(path, encoding='utf-8', newline='') as handle:
                source = handle.read()
            updated = apply_edits(source, edits)
            if not dry_run and updated != source:
                write_atomically(path, updated)
        return {
            'ok': True,
            'path': os.path.relpath(path, REPO_ROOT),
            'edits': len(edits),
            'dry_run': dry_run,
        }

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode('utf-8')
        self._send_bytes(status, body, 'application/json; charset=utf-8')

    def _send_bytes(self, status, body, content_type):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('port', nargs='?', type=int, default=8767)
    args = parser.parse_args()
    handler = functools.partial(EditorHandler, directory=REPO_ROOT)
    # Bound to loopback only: this server writes files.
    server = http.server.ThreadingHTTPServer((HOST, args.port), handler)
    print(f'Serving {REPO_ROOT} at http://{HOST}:{args.port}/ '
          '(append ?edit to a page URL to edit it)', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
