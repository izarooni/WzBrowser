# WzBrowser

Browse and edit `.wz` files in your web browser.

It comes in two parts:

| Part | What it is |
|---|---|
| **API** (`WzBrowser.Api` → `WzBrowser.exe`) | A small Windows program that reads and writes `.wz` files on your computer, using [MapleLib](https://github.com/lastbattle/MapleLib). |
| **Web app** (`WzBrowser.Web`) | The page you use. It's a static site and talks to the API, can be hosted anywhere. |

## Your files stay on your PC

> **The server runs on YOUR PC, and the website does not collect any data at all.**

- **The server is `WzBrowser.exe`, and you run it yourself.** It opens, edits and saves your `.wz` files right on your computer. By default it only listens on `127.0.0.1`, which other computers can't reach.
- **The website is only the page you look at.** Once it loads, your browser talks straight to the server on your own PC (`http://127.0.0.1:5178`). Your files, folder names and edits are never uploaded to the website.
- **No accounts, no cookies, no analytics, no tracking.** Settings such as the theme, window layout and recent folders are kept in your own browser, and clearing the site's data removes them.

This changes only if you choose to: by pointing the web app at a server on another computer, by opening yours to the network with `--host`, or by connecting an AI such as Claude (see [MCP](#using-it-from-claude-mcp)), which then receives the data it reads.

## Quick start

```powershell
git -c core.longpaths=true clone --recurse-submodules https://github.com/izarooni/WzBrowser.git
build-api.bat              # builds the API into dist\WzBrowser.exe
build-web.bat              # builds the web app into dist\wwwroot
dist\WzBrowser.exe         # starts the API on http://127.0.0.1:5178
npm run dev                # in WzBrowser.Web: serves the web app on http://localhost:5173
```

Open the web app, click **Open file…** and pick a `.wz` file. You need the .NET 10 SDK and Node.js to build.

## Running the API

```powershell
WzBrowser.exe [--port 5178] [--host 127.0.0.1] [--root FOLDER] [--read-only] [--allow-origin URL]...
```

| Argument | Environment variable | Default | What it does |
|---|---|---|---|
| `--port N` | `WZBROWSER_PORT` | `5178` | Port to listen on. If it's busy, the next free one is used. |
| `--host ADDR` | | `127.0.0.1` | Address to listen on. |
| `--root FOLDER` | `WZBROWSER_ROOT` | none | Pin the server to a library folder (see below). |
| `--read-only` | | off | Files can be viewed but not changed, by anyone, including on this computer and through MCP. |
| `--allow-origin URL` | `WZBROWSER_ORIGINS` (comma separated) | none | Let a web app hosted at that address call the API. You can repeat it. `localhost` is always allowed. |

### Library folder (`--root`)

Without a root, the web app can browse your whole disk to open files. With a root:
- only `.wz` files inside that folder can be opened or saved to;
- **Open file…** shows a searchable list of them;
- files get a tab with a table of the whole library's data: Mobs on Mob, Mob Locations on Etc (if it has a `MobLocation.img`) and NPCs on Npc.

Without a root, those tables read the install the open file is in instead (its folder, or up to two folders up).

Character.wz, Item.wz and Skill.wz open on a grid of thumbnails by section (a slot, an inventory tab, a job). Clicking one shows its properties, which can be edited in place, and String's name, description and other text (a skill's per-level descriptions: h, h1, h2, ...), which are saved to String.wz.

Mob.wz's **Mobs** tab lists every monster with its stats. Click one to change, add or remove any of them, or to find it in the raw tree. The table shows unsaved edits.

Npc.wz's **NPCs** tab lists every NPC with its name, func, quests and maps. One box searches names, funcs, quests and ids; the other searches what the NPCs hold in Npc.wz and String.wz, by property name or text: `trunkGet | trunkPut` finds either, `n0=storage` finds a text in one property. Click a quest to open it in Quest.wz, or the button on the right to find the NPC in the raw tree. The table reads the files on disk, without unsaved edits.

Map.wz (or a modular part holding maps) opens on a map editor. Click a thing to select it, then drag it; a drag anywhere else, or with the middle button, moves the view, and Shift+drag selects everything in a rectangle. Alt+click reaches what is underneath. Copy, cut and paste (Ctrl+C, Ctrl+X, Ctrl+V, also between maps of the file), duplicate (Ctrl+D), flip (Ctrl+F) and delete, or place and draw new tiles, objects, backgrounds, mobs, NPCs, reactors, portals, footholds, ladders, ropes, seats and areas. A grid can be shown and snapped to, for footholds separately. It also makes new maps and copies of maps, redraws minimaps, checks maps for problems and exports them as pictures.

Quest.wz opens on a list of quests. Below it, new quests are made from an unused id, empty or as a copy of the open one. A quest's Edit tab creates its About, Requirements, Dialogue and Actions (QuestInfo, Check, Say and Act) and the stages in them, adds requirements and rewards from a menu, picks items, NPCs, mobs, maps, skills and other quests by id or name, and chains quests together.

Double-click a window's title bar (or use the button beside close) to maximize it.

Ctrl+Z and Ctrl+Y undo and redo edits to any file. The History window lists them, and clicking one goes back or forward to it. Saving, reverting or closing a file takes its edits out of the history.

With `--read-only` as well, only files with a view or table of their own can be opened, and only that view and table are shown: no raw tree.

## Running the web app

```powershell
npm install
npm run dev              # development server on http://localhost:5173
npm run build            # static site in build/client
npm run preview          # serve build/client on http://localhost:4173 (npm run preview -- 8080 for another port)
```

The web app connects to `http://127.0.0.1:5178` unless one of these changes it (later ones win):
1. `VITE_API_URL` at build time.
2. A `config.json` next to `index.html` on the hosted site, which needs no rebuild:
   ```json
   { "apiBase": "https://wz-api.example.com" }
   ```
3. The address each user sets in the app (sliders icon). This option is hidden when the API has a library folder.

Serve `index.html` and `sw.js` with `Cache-Control: no-cache` so updates reach users. The project path must not contain `#`.

To host it under a path instead of at the root, for example `example.com/wz`, set `WZ_BASE` when building (`$env:WZ_BASE='/wz/'; npm run build` in PowerShell).

### Hosting the web app on a domain (`--allow-origin`)

The web app runs in each user's browser and calls the API directly, so the API only answers pages it trusts. `localhost` and `127.0.0.1` are always trusted. If you host `dist\wwwroot` somewhere else, for example behind nginx at `http://wz.example.com`, the browser marks every API request as coming from that address and the API refuses it until you allow it:

```powershell
WzBrowser.exe --allow-origin http://wz.example.com
```

The value must match the address in the browser's address bar exactly: scheme (`http` vs `https`), domain, and port if it isn't the default (`http://wz.example.com:8080`). No path and no trailing slash is needed. Repeat the flag, or comma-separate `WZBROWSER_ORIGINS`, to allow several addresses (e.g. both `http://` and `https://`, or with and without `www.`).

Chrome and Edge may ask each user to allow the site to reach devices on their local network the first time; they need to accept. Safari blocks `https://` pages from calling `http://127.0.0.1`, so Safari users need the site on `http://`.

## Using the web app

Click a picture to see it full size.

<table>
<tr>
<td width="50%" valign="top"><a href="item_editor.gif"><img src="item_editor.gif" alt="Browsing weapons as thumbnails and editing a sword's attack"></a><br><b>Items, equipment and skills</b><br>Browse <code>Character.wz</code>, <code>Item.wz</code> and <code>Skill.wz</code> as thumbnails and edit properties in place.</td>
<td width="50%" valign="top"><a href="map_editor.gif"><img src="map_editor.gif" alt="Opening maps and dragging a mob to a new spot in the map editor"></a><br><b>Map editor</b><br>Pick a map, zoom and pan around it, and drag mobs, NPCs, portals and tiles where you want them.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="quest_editor.gif"><img src="quest_editor.gif" alt="Viewing a quest chain and its Edit tab"></a><br><b>Quest editor</b><br>See and change each quest's requirements, dialogue and rewards, and the chain it belongs to.</td>
<td width="50%" valign="top"><a href="mob_table.gif"><img src="mob_table.gif" alt="Scrolling through the mob table"></a><br><b>Monsters</b><br>Search and sort every mob in <code>Mob.wz</code>. Click one to edit, add or remove its stats.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="cash_shop_editor.gif"><img src="cash_shop_editor.gif" alt="Adding a Cash Shop category and items, then changing prices"></a><br><b>Cash Shop</b><br>Add categories, add several items at once by id, and change prices in <code>Etc.wz</code>.</td>
<td width="50%" valign="top"><a href="moveable_canvas.gif"><img src="moveable_canvas.gif" alt="Moving windows around the canvas"></a><br><b>Windows on a canvas</b><br>Open several files side by side, then move, resize and collapse them.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="drag_drop_delete.gif"><img src="drag_drop_delete.gif" alt="Dragging nodes between files and deleting them"></a><br><b>Drag and drop</b><br>Drag nodes from one file to another to copy them, or delete them.</td>
<td width="50%" valign="top"><a href="extract_multiple_images.gif"><img src="extract_multiple_images.gif" alt="Exporting every image under a node"></a><br><b>Export images</b><br>Save every picture under a node as PNGs in one zip.</td>
</tr>
</table>

Each opened file is a window on a canvas. Pan by dragging the background (or with the middle mouse button anywhere), and move, resize or collapse windows. When a view reads another file, such as String.wz for names or Npc.wz for an NPC, that file opens in its own window behind it (once per page load, so a window you close stays closed).

Drag a node from one window onto a folder or image in another to copy it (hold **Shift** to move it instead). Select a node and press **Delete** to remove it. Right-click an .img or property and choose **New property…** to add one; right-click a folder (or, for the file itself, use the **+** button above the tree) to add an empty directory or .img. Edits stay in memory until you press **Ctrl+S**, which always writes a new file (`Map.edited.wz`, …) and leaves the original untouched.

Right-click a node and choose **Export all images** to save every canvas under it as PNGs in one go, in a zip laid out like the tree. Each folder also gets a small `.props` file with everything else in it (delay, origin, the pixel format, other values, real names), so the zip can go back in: right-click a node and choose **Import zip…**. Folders become .imgs and sub-properties of the same name, created if missing; PNGs become canvases. A zip you make by hand works too: without a `.props`, folders become sub-properties and new pictures are stored lossless.

Server XML goes back in the same way: right-click a folder and choose **Import XML…** (or, for the file itself, use the import button above the tree) to add one or more `.img.xml` files as .imgs, or an .img or property to add an XML's values to it. If any of those names are already there, it asks whether to replace them, keep both (the new ones get a `_copy` name), or cancel and import nothing. Pasting asks the same.

Right-click an .img and choose **Export to XML** to save it as server XML (`0100100.img.xml`), the same as **Convert to XML…** writes it: canvases keep their size and children but not their pixels, and unsaved edits are included.

## Using it from Claude (MCP)

The API also serves an [MCP](https://modelcontextprotocol.io) server at `/mcp`, so Claude can read and edit files in bulk. Claude works on the same open files as the web app, so its edits show up there as unsaved changes.

Register it with Claude Code **once**:

```powershell
claude mcp add --scope user --transport http wzbrowser http://127.0.0.1:5178/mcp
```

Claude Code saves this, so you don't run it again when you restart the API. Without `--scope user`, it's only saved for the folder you ran it in.

After that, just have `WzBrowser.exe` running whenever you use Claude with it; Claude connects when a session starts. If the API wasn't running then, start it and reconnect with `/mcp` in Claude Code.

Re-run the command only if the address changes. For example, if port 5178 is busy the API picks the next free one, so check the `MCP server:` line it prints at startup. Start it with `--port` to keep the address fixed. To replace the saved address, run `claude mcp remove wzbrowser --scope user`, then add it again.

| Tool | What it does |
|---|---|
| `wz_library`, `wz_list_files`, `wz_open`, `wz_close` | Find, open and close files |
| `wz_children`, `wz_get_nodes` | Read nodes. `wz_get_nodes` reads many paths at once, with their subtrees. |
| `wz_search` | Find nodes by name in open files, or in every `.wz` in a folder |
| `wz_batch` | Many `set` / `rename` / `create` / `delete` / `copy` / `move` steps across files in one call. **All or nothing**: if one step fails, the rest are undone. `dryRun` checks without changing anything. |
| `wz_save`, `wz_revert` | Save to a new file, or discard edits |
| `wz_quests`, `wz_quest`, `wz_commodity`, `wz_set_commodity` | The quest and Cash Shop views |
| `wz_xml_export`, `wz_xml_export_status` | Convert `.wz` files to server XML (`{Name}.wz/.../{image}.img.xml`). Runs in the background; poll the status tool with the job id, or cancel it. Canvases keep their size but not their pixels, and open files are exported with their unsaved edits. |

The MCP server only answers programs on the same computer.
