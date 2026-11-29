interface TuiSelectInstance<T> {
  title(text: string): this;
  pageSize?(n: number): this;
  add(label: string, value: T, opts?: { desc?: string }): this;
  run(): Promise<T | null | undefined>;
}

interface TuiMultiSelectInstance<T> {
  title(text: string): this;
  add(label: string, value: T, opts?: { desc?: string; selected?: boolean }): this;
  run(): Promise<T[] | null | undefined>;
}

interface TuiConfirmInstance {
  run(): Promise<boolean>;
}

interface TuiTextPromptInstance {
  run(): Promise<string>;
}

interface TuiToastInstance {
  setTitle(title: string): this;
  setAppName(name: string): this;
  setSound?(sound: string): this;
  show(): Promise<unknown>;
}

interface TuiNotificationOpts {
  title: string;
  message: string;
  appName?: string;
  images?: Array<{ src: string; placement?: string; hintCrop?: string }>;
  launch?: string;
}

interface TuiModule {
  Select?: new <T = string>() => TuiSelectInstance<T>;
  MultiSelect?: new <T = string>() => TuiMultiSelectInstance<T>;
  Confirm?: new (opts: { title: string; initialValue?: boolean }) => TuiConfirmInstance;
  TextPrompt?: new (opts: {
    title: string;
    placeholder?: string;
    validate?: (v: string) => boolean | string;
  }) => TuiTextPromptInstance;
  CancelError?: new (...args: unknown[]) => Error;
  ToastBuilder?: { create?: (message: string) => TuiToastInstance };
  Notification?: { show?: (opts: TuiNotificationOpts) => Promise<unknown> };
}

async function loadTui(): Promise<TuiModule> {
  return (await import("@rilaptra/tui")) as unknown as TuiModule;
}

export function isTuiCancel(err: unknown, cancelCtor?: unknown): boolean {
  if (typeof cancelCtor === "function" && err instanceof cancelCtor) return true;
  if (err instanceof Error) {
    return err.name === "CancelError" || /cancel|abort|interrupt/i.test(err.message);
  }
  return false;
}

export async function tuiConfirm(title: string, initialValue = true): Promise<boolean> {
  const tui = await loadTui();
  if (!tui.Confirm) return initialValue;
  try {
    return await new tui.Confirm({ title, initialValue }).run();
  } catch (err) {
    if (isTuiCancel(err, tui.CancelError)) return false;
    throw err;
  }
}

export async function tuiSelect<T extends string>(
  title: string,
  options: Array<{ label: string; value: T; desc?: string }>,
  pageSize = 10,
): Promise<T | null> {
  const tui = await loadTui();
  if (!tui.Select) return options[0]?.value ?? null;
  try {
    const sel = new tui.Select<T>().title(title);
    if (typeof sel.pageSize === "function") sel.pageSize(pageSize);
    for (const opt of options) {
      sel.add(opt.label, opt.value, opt.desc ? { desc: opt.desc } : undefined);
    }
    return (await sel.run()) ?? null;
  } catch (err) {
    if (isTuiCancel(err, tui.CancelError)) return null;
    throw err;
  }
}

export async function tuiMultiSelect<T extends string>(
  title: string,
  options: Array<{ label: string; value: T; desc?: string; selected?: boolean }>,
): Promise<T[] | null> {
  const tui = await loadTui();
  if (!tui.MultiSelect) return options.filter((o) => o.selected !== false).map((o) => o.value);
  try {
    const ms = new tui.MultiSelect<T>().title(title);
    for (const opt of options) {
      ms.add(opt.label, opt.value, { desc: opt.desc, selected: opt.selected });
    }
    return (await ms.run()) ?? null;
  } catch (err) {
    if (isTuiCancel(err, tui.CancelError)) return null;
    throw err;
  }
}

export async function tuiTextPrompt(opts: {
  title: string;
  placeholder?: string;
  validate?: (v: string) => boolean | string;
}): Promise<string> {
  const tui = await loadTui();
  if (!tui.TextPrompt) return "";
  return await new tui.TextPrompt(opts).run();
}

export async function tuiNotify(opts: {
  title: string;
  message: string;
  appName?: string;
  icon?: string;
  launchUrl?: string;
  isError?: boolean;
}): Promise<void> {
  try {
    const tui = await loadTui();
    if (!opts.isError && tui.Notification?.show) {
      await tui.Notification.show({
        title: opts.title,
        message: opts.message,
        appName: opts.appName ?? "rship",
        ...(opts.icon
          ? { images: [{ src: opts.icon, placement: "appLogoOverride", hintCrop: "circle" }] }
          : {}),
        ...(opts.launchUrl ? { launch: opts.launchUrl } : {}),
      });
      return;
    }
    if (tui.ToastBuilder?.create) {
      const toast = tui.ToastBuilder.create(opts.message)
        .setTitle(opts.title)
        .setAppName(opts.appName ?? "rship");
      if (typeof toast.setSound === "function") toast.setSound("Default");
      await toast.show();
    }
  } catch {
    // Never fail a pipeline on OS toast errors
  }
}
