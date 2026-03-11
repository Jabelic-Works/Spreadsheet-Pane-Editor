export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function scheduleBoundedRetries(
  delaysMs: readonly number[],
  task: () => void
): () => void {
  let cancelled = false;
  const timerIds = delaysMs.map((delayMs) =>
    window.setTimeout(() => {
      if (!cancelled) {
        task();
      }
    }, delayMs)
  );

  return () => {
    cancelled = true;
    for (const timerId of timerIds) {
      window.clearTimeout(timerId);
    }
  };
}

export async function retryWithDelays(
  delaysMs: readonly number[],
  task: (attempt: number) => boolean | Promise<boolean>
): Promise<boolean> {
  if (await task(0)) {
    return true;
  }

  for (let attempt = 0; attempt < delaysMs.length; attempt += 1) {
    await wait(delaysMs[attempt]);
    if (await task(attempt + 1)) {
      return true;
    }
  }

  return false;
}
