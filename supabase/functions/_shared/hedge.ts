/** 가끔 한 번씩 늦어지는 서버에 쓴다. after(ms) 안에 답이 없으면 한 번 더 묻고 먼저 온 답을 쓴다. 먼저 실패하면 두 번째를 기다린다. */
export async function hedged<T>(run: (signal: AbortSignal, backup: boolean) => Promise<T>, after: number, limit: number): Promise<T> {
  const stop = new AbortController(), signal = AbortSignal.any([stop.signal, AbortSignal.timeout(limit)]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const second = new Promise<T>((resolve, reject) => { timer = setTimeout(() => run(signal, true).then(resolve, reject), after); });
  try {
    return await Promise.any([run(signal, false), second]);
  } catch (error) {
    throw (error as AggregateError).errors[0];
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
