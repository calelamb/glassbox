# Glassbox for Visual Studio Code

Start the local Glassbox daemon, then choose **Glassbox** in the Activity Bar. Use **Glassbox: Select Run or Event** with a run ID, a run and event ID, or a companion link. **Open Expanded Inspector** and **Open Companion** carry the current selection to the next view.

Set `glassbox.port` if the daemon uses a port other than 7337. The local daemon supplies the viewer and captures data independently of the extension.

From a Glassbox checkout, run `./scripts/demo-vscode.py` on a Linux Docker host
to open the sidebar on a fresh agent run. The launcher requires extension
version 0.1.1 or later. You can also open a captured run in the sidebar from
another tool with `code --open-url 'vscode://glassbox.inspector/sidebar?run=RUN&zoom=1'`.
URL-encode the run ID when constructing this link.
