import ui from "@opencode/ui";

const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const maxEditableBytes = 512 * 1024;

interface Draft {
  original: string;
  editor: Editor;
  saving: boolean;
  error: string;
}

export function workspace(ctx: WindowContext, session: Session) {
  const files = ctx.GetService("Workspace");
  const layout = ctx.GetService("Layout");
  const changed = ctx.CreateSignal<[]>();
  const filter = ctx.CreateEditor("");
  const tabs: string[] = [];
  const drafts = new Map<string, Draft>();
  const opening = new Set<string>();
  const editRequests = new Map<string, number>();
  const editErrors = new Map<string, string>();
  let active: string | undefined,
    doc: CodeDocument | undefined,
    tree: FileTreeModel | undefined;
  let timer: TaskHandle | undefined;
  let isMounted = false;
  let watcher: WatchHandle | undefined;
  let needsRefresh = false,
    hasFileChanged = false;
  const isLocal = () =>
    session.serverId === "local" &&
    ctx.GetService("Servers").Endpoint("local")?.sameMachine === true;
  const isRouted = () => {
    const routed = ctx.GetService("Sessions").Routed();
    return (
      routed?.id === session.id &&
      routed.serverId === session.serverId &&
      routed.directory === session.directory
    );
  };
  function tooLargeToEdit(text: string) {
    let bytes = 0;
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code <= 0x7f) bytes++;
      else if (code <= 0x7ff) bytes += 2;
      else if (
        code >= 0xd800 &&
        code <= 0xdbff &&
        text.charCodeAt(index + 1) >= 0xdc00 &&
        text.charCodeAt(index + 1) <= 0xdfff
      ) {
        bytes += 4;
        index++;
      } else bytes += 3;
      if (bytes > maxEditableBytes) return true;
    }
    return false;
  }

  function edit(path: string) {
    if (!path || drafts.has(path) || opening.has(path)) return;
    if (!isLocal()) {
      editErrors.set(path, "File editing requires a local desktop session.");
      changed.Fire();
      return;
    }
    const request = (editRequests.get(path) ?? 0) + 1;
    editRequests.set(path, request);
    editErrors.delete(path);
    opening.add(path);
    changed.Fire();
    task.spawn(async () => {
      try {
        if (!isRouted())
          throw new Error("Open this session to edit its files.");
        const result = await files.ReadFileAsync(path);
        if (!isRouted())
          throw new Error(
            "The active session changed before the file was opened.",
          );
        if (result.error) throw new Error(result.error);
        if (result.text === undefined)
          throw new Error("The file could not be read as UTF-8 text.");
        if (tooLargeToEdit(result.text))
          throw new Error("Text editing is limited to files up to 512 KiB.");
        if (editRequests.get(path) !== request) return;
        drafts.set(path, {
          original: result.text,
          editor: ctx.CreateEditor(result.text),
          saving: false,
          error: "",
        });
      } catch (cause) {
        if (editRequests.get(path) === request)
          editErrors.set(path, String(cause));
      } finally {
        if (editRequests.get(path) === request) {
          opening.delete(path);
          changed.Fire();
        }
      }
    });
  }

  function cancelEdit(path: string) {
    const draft = drafts.get(path);
    if (draft?.saving) return;
    editRequests.set(path, (editRequests.get(path) ?? 0) + 1);
    opening.delete(path);
    drafts.delete(path);
    editErrors.delete(path);
    if (active === path) doc?.Reload();
    changed.Fire();
  }

  function save(path: string) {
    const draft = drafts.get(path);
    if (!draft || draft.saving) return;
    const content = draft.editor.Text();
    draft.saving = true;
    draft.error = "";
    changed.Fire();
    task.spawn(async () => {
      try {
        if (!isLocal())
          throw new Error("File editing requires a local desktop session.");
        if (!isRouted())
          throw new Error("Open this session to save its files.");
        if (tooLargeToEdit(content))
          throw new Error("Text editing is limited to files up to 512 KiB.");
        const current = await files.ReadFileAsync(path);
        if (!isRouted())
          throw new Error(
            "The active session changed before the file was saved.",
          );
        if (current.error) throw new Error(current.error);
        if (current.text === undefined)
          throw new Error("The current file could not be read as UTF-8 text.");
        if (current.text !== draft.original)
          throw new Error(
            "This file changed on disk while you were editing. Cancel and reopen it to load the latest version.",
          );
        const result = await files.WriteFileAsync(path, content);
        if (!result.ok)
          throw new Error(result.error || "The file could not be saved.");
        if (drafts.get(path) !== draft) return;
        drafts.delete(path);
        editErrors.delete(path);
        if (active === path) doc?.Reload();
        tree?.Refresh();
        needsRefresh = true;
        hasFileChanged = true;
      } catch (cause) {
        if (drafts.get(path) === draft) draft.error = String(cause);
      } finally {
        draft.saving = false;
        changed.Fire();
      }
    });
  }

  function projectFile(path: string) {
    const draft = drafts.get(path);
    if (draft)
      return ui.col({ h: "full", w: "full", minH: 0, gap: 6 }, [
        ui.row({ align: "center", gap: 6, w: "full" }, [
          ui.text("Editing", { grow: 1, color: "status-warning" }),
          ui.button({
            text: draft.saving ? "Saving…" : "Save",
            disabled: draft.saving,
            onPress: () => save(path),
          }),
          ui.button({
            text: "Cancel",
            disabled: draft.saving,
            onPress: () => cancelEdit(path),
          }),
        ]),
        draft.error &&
          ui.text(draft.error, { role: "alert", wrap: true, pad: 8 }),
        ui.field({
          editor: draft.editor,
          label: `Edit ${name(path)}`,
          multiline: true,
          mono: true,
          lineNumbers: true,
          readOnly: draft.saving,
          w: "full",
          grow: 1,
          minH: 0,
        }),
      ]);

    if (opening.has(path))
      return ui.col({ h: "full", w: "full", gap: 8, pad: 12 }, [
        ui.text("Loading file for editing…", { role: "status" }),
        ui.button({ text: "Cancel", onPress: () => cancelEdit(path) }),
      ]);

    const error = editErrors.get(path);
    if (!doc || doc.Missing())
      return ui.text("This file no longer exists.", { pad: 12 });
    if (doc.Binary())
      return ui.text("Binary file. Text preview unavailable.", { pad: 12 });

    return ui.col({ h: "full", w: "full", minH: 0, gap: 6 }, [
      ui.row({ align: "center", gap: 8, w: "full" }, [
        ui.text("Preview", { grow: 1, color: "text-weak" }),
        ui.button({
          text: "Edit",
          disabled: !isRouted() || !isLocal(),
          help: isLocal()
            ? undefined
            : "Editing requires a local desktop session.",
          onPress: () => edit(path),
        }),
      ]),
      error && ui.text(error, { role: "alert", wrap: true, pad: 8 }),
      ui.codeView({
        doc,
        grow: 1,
        minH: 0,
        w: "full",
        showLineNumbers: true,
      }),
    ]);
  }

  // Only a visible render renews the timer. The narrow More view has no blur callback.
  function schedule() {
    if (!isMounted) return;
    if (needsRefresh || hasFileChanged) {
      const shouldPoll = needsRefresh;
      const shouldReload = hasFileChanged || !watcher;
      needsRefresh = hasFileChanged = false;
      task.defer(() => {
        if (
          !isMounted ||
          ctx.GetService("Sessions").Routed()?.id !== session.id
        )
          return;
        if (shouldPoll) tree?.Refresh();
        if (shouldReload) doc?.Reload();
      });
    }
    if (timer) return;
    timer = task.delay(3, () => {
      timer = undefined;
      if (!isMounted) return;
      needsRefresh = true;
      changed.Fire();
    });
  }
  function select(tab: string | undefined) {
    active = tab;
    watcher?.Close();
    watcher = undefined;
    doc?.Close();
    doc = tab ? files.OpenDocument(tab) : undefined;
    doc?.Reload();
    if (tab && isLocal()) {
      try {
        watcher = files.WatchPath(tab);
        watcher.Changed.Connect(() => {
          hasFileChanged = true;
          changed.Fire();
        });
      } catch {
        /* Missing files use the same visible refresh fallback as remote files. */
      }
    }
    changed.Fire();
  }
  function open(path: string) {
    if (!path) return;
    if (!tabs.includes(path)) tabs.push(path);
    select(path);
  }
  filter.Submitted.Connect((text) => {
    const query = text.trim();
    if (!query) return;
    const match = tree?.Find(query)[0];
    if (match) open(match);
  });
  function close(index: number) {
    const [removed] = tabs.splice(index, 1);
    if (removed === active) select(tabs[index] ?? tabs[index - 1]);
    else changed.Fire();
  }
  const key = (index: number) => `file-tab-${index}`;
  function shortcut(index: number, event: UiEvent) {
    if (event.keyName === "Delete") close(index);
    else if (event.keyName === "Home") select(tabs[0]);
    else if (event.keyName === "End") select(tabs[tabs.length - 1]);
    else
      select(
        tabs[
          (index + tabs.length + (event.keyName === "ArrowLeft" ? -1 : 1)) %
            tabs.length
        ],
      );
    if (active !== undefined) layout.Focus(key(tabs.indexOf(active)));
  }
  function editors() {
    const path = active;
    return ui.col({ h: "full", w: "full", minW: 0, gap: 6 }, [
      !!tabs.length &&
        ui.frame(
          {
            direction: "row",
            w: "full",
            role: "group",
            label: "Open filesystem tabs",
            scrollX: true,
            focusGroup: true,
            gap: 4,
          },
          tabs.map((tab, index) => {
            const draft = drafts.get(tab);
            const dirty = !!draft && draft.editor.Text() !== draft.original;
            const label = `${name(tab)}${dirty ? " •" : ""}`;
            return ui.row(
              {
                align: "center",
                gap: 3,
                fill: active === tab ? "surface-selected" : "surface-1",
                radius: 6,
              },
              [
                ui.frame(
                  {
                    key: key(index),
                    role: "tab",
                    selected: active === tab,
                    focusable: true,
                    pad: 8,
                    label,
                    help: tab,
                    onPress: () => select(tab),
                    keys: ["ArrowLeft", "ArrowRight", "Home", "End", "Delete"],
                    onKey: (event) => shortcut(index, event),
                  },
                  [ui.text(label, { maxW: 190, truncate: true })],
                ),
                ui.iconButton({
                  icon: "close-small",
                  label: `Close ${label}`,
                  size: "small",
                  onPress: () => close(index),
                }),
              ],
            );
          }),
        ),
      doc && active
        ? projectFile(active)
        : ui.text("Select a file to open it.", {
            color: "text-weak",
            pad: 14,
          }),
      path &&
        ui.text(path, {
          size: 12,
          truncate: true,
          help: path,
          selectable: true,
          color: "text-weak",
          pad: 6,
        }),
    ]);
  }
  function mount() {
    if (isMounted) {
      tree?.Refresh();
      doc?.Reload();
      return;
    }
    isMounted = true;
    tree = files.OpenTree(session.directory);
    tree.Refresh();
    select(active);
  }
  function dispose() {
    if (!isMounted) return;
    isMounted = false;
    if (timer) task.cancel(timer);
    timer = undefined;
    watcher?.Close();
    watcher = undefined;
    needsRefresh = hasFileChanged = false;
    tree?.Close();
    tree = undefined;
    doc?.Close();
    doc = undefined;
  }
  function render(view: View, props: PanelProps) {
    if (props.active) schedule();
    const isNarrow = props.width < 480;
    const query = filter.Text();
    const editorVersion = active ? drafts.get(active)?.editor.Version() : "";
    return view.Memo(
      "workspace",
      `${session.serverId}:${session.id}:${session.directory}:${changed.Version()}:${tree?.Version()}:${doc?.Version()}:${editorVersion}:${filter.Version()}:${query}:${isNarrow}`,
      () => {
        const sidebar = ui.col({ h: "full", w: "full", minH: 0, gap: 6 }, [
          ui.field({
            key: "project-file-filter",
            editor: filter,
            variant: "filter",
            placeholder: "Filter files",
          }),
          tree &&
            ui.fileTree({
              tree,
              filter: query,
              grow: 1,
              minH: 0,
              selectedPath: active || undefined,
              onSelect: (event) => {
                if (event.path) open(event.path);
              },
            }),
        ]);
        return ui.splitPane(
          {
            key: isNarrow ? "vertical" : "horizontal",
            dir: isNarrow ? "vertical" : "horizontal",
            w: "full",
            h: "full",
            size: isNarrow ? 180 : 240,
            minSize: 140,
          },
          [sidebar, editors()],
        );
      },
    );
  }
  return { mount, dispose, render, isMounted: () => isMounted };
}
