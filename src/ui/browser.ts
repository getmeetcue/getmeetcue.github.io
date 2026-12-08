/** The first Chrome and Edge that can share the sound of the whole computer on a Mac too. */
export const MIN_CHROME = 142;

/** Why the app cannot work in this browser, or null if it can. */
export function browserProblem(userAgent: string): 'mobile' | 'browser' | 'old' | null {
  if (/Android|iPhone|iPad|Mobile/.test(userAgent)) return 'mobile';
  const chrome = /Chrome\/(\d+)/.exec(userAgent);
  if (!chrome) return 'browser';
  return Number(chrome[1]) < MIN_CHROME ? 'old' : null;
}
