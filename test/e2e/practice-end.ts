export type PracticeTerminalEndReason = "enter" | "terminal-ended" | "terminal-error";
export type PracticeEndReason = PracticeTerminalEndReason | "tab-closed" | "tab-crashed" | "workspace-exited" | "interrupted";
type PracticeTabEvent = "close" | "crash";

export const practiceEndOutcome = {
  enter: { message: "Enter was pressed in the practice terminal.", exitCode: 0 },
  "tab-closed": { message: "The original Kinnso tab closed.", exitCode: 0 },
  "tab-crashed": { message: "The original Kinnso tab crashed.", exitCode: 1 },
  "terminal-ended": { message: "The practice terminal stopped providing input.", exitCode: 1 },
  "terminal-error": { message: "The practice terminal could not read input.", exitCode: 1 },
  "workspace-exited": { message: "The local workspace stopped unexpectedly.", exitCode: 1 },
  interrupted: { message: "The launcher received a stop signal.", exitCode: 0 },
} as const satisfies Record<PracticeEndReason, { message: string; exitCode: 0 | 1 }>;

export function pendingPracticeDownloadMessage(filenames: Iterable<string>): string | null {
  const names = [...new Set(filenames)].sort();
  return names.length ? `Practice downloads still unconfirmed when ending: ${names.join(", ")}.` : null;
}

export function watchPracticeTerminal(input: NodeJS.ReadableStream = process.stdin) {
  const controller = new AbortController();
  let reason: PracticeTerminalEndReason | undefined;
  const stop = () => {
    input.off("data", onInput);
    input.off("end", onInputEnd);
    input.off("close", onInputEnd);
    input.off("error", onInputError);
    input.pause();
  };
  const finish = (cause: PracticeTerminalEndReason) => {
    reason = cause;
    stop();
    controller.abort();
  };
  const onInputEnd = () => finish("terminal-ended");
  const onInputError = () => finish("terminal-error");
  const onInput = (chunk: Buffer | string) => {
    const newline = typeof chunk === "string" ? /[\r\n]/.test(chunk) : chunk.includes(10) || chunk.includes(13);
    if (newline) finish("enter");
  };

  if (!input.readable) onInputEnd();
  else {
    input.once("end", onInputEnd);
    input.once("close", onInputEnd);
    input.once("error", onInputError);
    // A partial line followed by end-of-file is lost input, not Enter.
    input.on("data", onInput);
    input.resume();
  }
  return { signal: controller.signal, get reason() { return reason; }, stop };
}

export function waitForPracticeEnd(
  page: { once(event: PracticeTabEvent, listener: () => void): void; off(event: PracticeTabEvent, listener: () => void): void; isClosed(): boolean },
  signal: AbortSignal,
  { input, serverExited, terminal = watchPracticeTerminal(input) }: {
    input?: NodeJS.ReadableStream; serverExited?: AbortSignal; terminal?: ReturnType<typeof watchPracticeTerminal>;
  } = {},
): Promise<PracticeEndReason> {
  return new Promise(resolve => {
    let finished = false;
    const finish = (reason: PracticeEndReason) => {
      if (finished) return;
      finished = true;
      page.off("close", onTabClose);
      page.off("crash", onTabCrash);
      signal.removeEventListener("abort", onInterrupt);
      serverExited?.removeEventListener("abort", onWorkspaceExit);
      terminal.signal.removeEventListener("abort", onTerminalEnd);
      terminal.stop();
      resolve(reason);
    };
    const onTabClose = () => finish("tab-closed");
    const onTabCrash = () => finish("tab-crashed");
    const onInterrupt = () => finish("interrupted");
    const onWorkspaceExit = () => finish("workspace-exited");
    const onTerminalEnd = () => {
      if (terminal.reason) finish(terminal.reason);
    };

    page.once("close", onTabClose);
    page.once("crash", onTabCrash);
    signal.addEventListener("abort", onInterrupt, { once: true });
    serverExited?.addEventListener("abort", onWorkspaceExit, { once: true });
    terminal.signal.addEventListener("abort", onTerminalEnd, { once: true });
    if (signal.aborted) onInterrupt();
    else if (serverExited?.aborted) onWorkspaceExit();
    else if (page.isClosed()) onTabClose();
    else if (terminal.signal.aborted) onTerminalEnd();
  });
}
