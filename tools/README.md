# In-browser text editor

Edit the wording of any `.html` page in this repo in the browser and save it back to the source file. Local use only; `_config.yml` excludes this folder from GitHub Pages.

```sh
python3 tools/edit_server.py        # serves the repo at http://127.0.0.1:8767/
python3 tools/edit_server.py 9000   # another port
```

Open a page with `?edit`, e.g. <http://127.0.0.1:8767/design-variants/b3/index.html?edit>, click into any text, then press Save in the bottom-right toolbar. Review the result with `git diff` before committing.

- **Editable:** the text of every `p`, `h1`, `h2`, `h3`, `li` and `time` that contains no other such element, including link text. Cmd/Ctrl+B and Cmd/Ctrl+I add `<strong>` and `<em>`.
- **Not editable:** link targets (`href`), attributes, images, icons, layout. Enter is blocked, so no new paragraphs or list items; paste inserts plain text. Text inside `nav` and the footer year are skipped because page scripts change them at runtime.
- **Locked units** (dotted red outline, console warning) are blocks whose source text the editor cannot locate unambiguously; edit those in the file directly.
- A save is all-or-nothing: if any edited block no longer matches the source exactly (e.g. the file changed on disk), nothing is written. Reload and redo the edit.
