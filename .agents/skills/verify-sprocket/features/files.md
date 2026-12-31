# Files

The Files view in the workspace shows the selected project's tree. Opening a file adds an editor tab, and saving writes the file to disk. KiCad files open a viewer instead of the text editor: `.kicad_pcb` in Sprocket's board viewer, which draws a scene the server parses from the board, and `.kicad_sch` in Sprocket's schematic viewer, which draws one sheet at a time from a scene the server builds from every sheet the root reaches. A `.kicad_pro` shows its schematic the same way, plus PCB and 3D views when `<stem>.kicad_pcb` exists. The 3D view draws the same scene, and adds component models from KiCad's glTF export of a reduced board. The tree also creates, renames and deletes files. A Thread/Project toggle appears only when the open thread's cwd differs from the project path.

## Sub-features

- `files-tree` lists the project's directories and files.
- `files-open` opens a file in its own editor tab.
- `files-kicad` opens boards in the board viewer, and schematics and projects in the schematic viewer.
- `files-media` plays video and audio files.
- `files-pdf` shows PDFs in the browser's viewer.
- `files-kicad-3d` shows a board in 3D from the scene, and loads its component models from KiCad.
- `files-kicad-nets` finds parts and nets, highlights a net, cross-probes between schematic and board, and measures.
- `files-save` writes edits to disk with Control+s.
- `files-conflict` offers Reload and Overwrite when the file changed on disk during an edit.
- `files-discard` asks before closing a tab with unsaved edits.
- `files-create` adds a file from the toolbar and opens it.
- `files-menu` renames and deletes from a row's context menu, and open tabs follow.
- `files-search` filters the tree and opens the match with Enter.

## How to get to it (user POV)

- Click `New tab` in the workspace and choose `Files` in its view picker.

## Driving it with agent-browser

Precondition: the workspace shows `tab "Files" [selected]`, as in [side-panel.md](./side-panel.md).

- **Tree.** `snapshot -i` shows `button "New file"`, `button "New folder"`, `button "Refresh files"`, `textbox "Search files"`, and `treeitem "src"` and `treeitem "README.md"`.
- **Open.** Click `treeitem "README.md"`. `tab "README.md" [selected]` and `button "Close README.md tab"` appear. Markdown opens on `tab "Preview"`; click `tab "Edit"` to get the `textbox` holding `# Scratch`.
- **KiCad.** On `tab "Files"`, write a small board into the scratch repo (`printf '%s\n' '(kicad_pcb (version 20240108) (generator "pcbnew") (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal)))' > /tmp/verify-sprocket-scratch/board.kicad_pcb`), click `button "Refresh files"`, then click `treeitem "board.kicad_pcb"`. `tab "board.kicad_pcb" [selected]` shows `region "Board viewer for board.kicad_pcb"` with `toolbar "Board tools"`, holding `button "Layers"`, `button "Fit board"`, `button "Flip board"` and `button "Measure"`, not a `textbox`. `POST /api/workspace/file/kicad-scene` shows in `network requests`. `button "Layers"` toggles a list of layer checkboxes, one per board layer, with copper, silkscreen, `Edge.Cuts` and `Holes` checked and mask, paste, courtyard, fab and user layers unchecked. Zooming in on a real board shows pad numbers and net names in white over the pads. Clicking a pad or track on a real board shows `region "Selected item"` with its net and layer, and tints the item white; Escape clears both. `.kicad_sch` shows `region "Schematic viewer for <path>"` with `toolbar "Schematic tools"` holding `button "Fit page"`, and `button "Sheets"` when it has subsheets, and `POST /api/workspace/file/kicad-schematic` shows in `network requests`. Copy a hierarchical demo such as `complex_hierarchy` from `~/.sprocket/connectors/kicad/<version>/kicad/share/kicad/demos/` to check sheets: `button "Sheets"` lists the sheet tree by page number and a row opens its sheet. Clicking a sheet on the canvas selects it with `button "Open sheet"`; double-clicking opens it. `navigation "Sheet path"` shows breadcrumbs back to `Root`. Clicking a symbol shows `region "Selected item"` with its reference, value, footprint and fields; a pin shows its number, name and type. Editing a sheet on disk redraws it on the same sheet at the same camera. A `.kicad_pro` shows only the schematic viewer until `<stem>.kicad_pcb` exists. Then `group "Board view"` adds `button "Schematic"`, `button "PCB"` and `button "3D"`. Writing the board on disk redraws it at the same camera. There is no unsaved-dot / Control+s path. Cleanup resets the scratch files.
- **KiCad 3D.** Open a board with footprints, such as a template copied from `~/.sprocket/connectors/kicad/<version>/kicad/share/kicad/template/`. Click `button "3D"` in `group "Board view"`. The board appears from the existing scene while `status` "Loading components…" shows. Component models need the KiCad integration in the `~/.sprocket-dev-verify` profile. Without it, the board stays visible with a non-blocking component error. Drag to orbit, right-drag or Shift-drag to pan, and scroll to zoom. Check `button "Components"`, `button "Fit board"` and `button "Flip board"`. `button "2D"` and back to `button "3D"` makes no new `POST /api/workspace/file/kicad-models` in `network requests`. Editing a track on disk updates the board at the same camera angle without another component export. Moving a footprint changes the models key and loads the models again.
- **KiCad nets.** Copy a whole demo project with its `.kicad_pro`, `.kicad_pcb` and sheets, such as `jetson-agx-thor-baseboard`, into the scratch repo. Schematic nets come from `kicad-cli` in the `~/.sprocket-dev-verify` profile. Without it, the schematic shows `status` "Nets unavailable: …". Otherwise `POST /api/workspace/file/kicad-schematic-nets` follows `kicad-schematic` in `network requests` and takes about 5 s on Jetson. Typing in `combobox "Find symbols and nets"` (on boards, `combobox "Find footprints and nets"`) lists `listbox "Results"`. Enter picks the first result, frames it, and opens its sheet. Picking a net or clicking a wire or pin dims everything but the net, and `region "Selected item"` shows `Net`. In a `.kicad_pro`, a symbol, footprint or net shows `button "Show in PCB"` or `button "Show in schematic"`, which switches views and selects the same part or net there. `button "Measure"` lets two clicks draw a ruler that snaps to pins, junctions and pad centers, with a `mm · dx · dy` label. Escape leaves Measure first, then clears the selection.
- **Edit.** Click the textbox, `agent-browser press Control+End`, then `agent-browser keyboard type "verified"`. The tab becomes `tab "README.md Unsaved changes"`.
- **Media.** Make a clip in the scratch repo with `/run/current-system/sw/bin/ffmpeg -f lavfi -i testsrc2=d=12 -f lavfi -i sine=d=12 -pix_fmt yuv420p demo.mp4` and open it from the tree. The tab shows `group "Video: demo.mp4"`. Click `button "Play demo.mp4"`, then press ArrowRight to skip 5 s and `k` to pause. An audio file shows `group "Audio: <name>"` with a waveform over `slider "Seek"`. Selecting another tab pauses playback, and replacing the file on disk reloads the player.
- **Save.** `agent-browser press Control+s`. The tab is `tab "README.md"` again, and `/tmp/verify-sprocket-scratch/README.md` ends with `verified`.
- **PDF.** Make one with `google-chrome --headless=new --user-data-dir=/tmp/pdf-profile --print-to-pdf=/tmp/verify-sprocket-scratch/demo.pdf <html file>` and open it from the tree. The tab holds `Iframe "demo.pdf"` with Chrome's page thumbnails. Replacing the file on disk reloads it.
- **Conflict.** Type ` again`, then run `echo external >> /tmp/verify-sprocket-scratch/README.md`. Within about 5 s, plain `snapshot` shows an `alert` "This file changed on disk while you were editing." with `button "Reload"` and `button "Overwrite"`. `Overwrite` saves the editor's text, and the file ends with `verified again` and no `external`.
- **Discard.** Type again and click `button "Close README.md tab"`. `dialog "Discard unsaved changes?"` offers `button "Cancel"` and `button "Discard and close"`. Discarding closes the tab and leaves the file on disk as last saved.
- **Create.** On `tab "Files"`, click `button "New file"`. A `treeitem "untitled"` with `textbox "Rename untitled"` appears. `agent-browser press Control+a`, type `new.ts` and press Enter. `tab "new.ts" [selected]` opens and the file exists in the scratch repo.
- **Rename.** Right-click `treeitem "new.ts"` as in Drive in `SKILL.md`. `menu "new.ts actions"` lists `Open`, `New file…`, `New folder…`, `Rename…`, `Delete…`, `Copy path` and `Copy relative path`. Choose `menuitem "Rename…"`, replace the text in `textbox "Rename new.ts"` with `renamed.ts`, and press Enter. The tab becomes `tab "renamed.ts"` and the file on disk is renamed.
- **Delete.** Right-click `treeitem "renamed.ts"` and choose `menuitem "Delete…"`. `dialog "Delete renamed.ts?"` says "You can’t undo this." Click `button "Delete"`. The row, its tab and the file are gone.
- **Search.** On `tab "Files"`, click `textbox "Search files"` and type `index`. The search box shows `1 of 1` on screen, but `snapshot -i` omits that counter. Drive on `button "Clear search"` and `treeitem "index.ts"`. `agent-browser press Enter` opens `tab "index.ts" [selected]`.

## Gotchas

- An edited tab's accessible name gains ` Unsaved changes`. Match on `tab "README.md` without the closing quote while it is dirty.
- Clicking the row of a file that already has a tab selects that tab instead of the Files tab. Click `tab "Files"` before the next tree action.
- On the new-thread screen, and on a thread whose cwd is the project, there is no `group "Files root"`. `button "Thread"` / `button "Project"` show only when `threadCwd` and the project path both exist and differ.
- `mouse down`/`mouse up` twice doesn't fire `dblclick` on the schematic canvas. Open sheets with `button "Open sheet"` or the sheet tree.
- Screenshots of the KiCad canvas can lag the last input by a frame or more. Wait about 2 s, or take a second screenshot, before judging a highlight.
- Canvas picks use a 3 px tolerance, so zoom in before clicking a wire.
