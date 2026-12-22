export const HUMAN_VIEW_MIN_RATIO: number
export const HUMAN_VIEW_MIN_MS: number

export function isHumanViewVisible(entry: IntersectionObserverEntry): boolean

export interface HumanViewQualifier {
  update(entry: IntersectionObserverEntry): void
  reset(): void
  cancel(): void
  readonly pending: boolean
  readonly qualified: boolean
}

export function createHumanViewQualifier(options: {
  onQualify: () => boolean | void
  delayMs?: number
  setTimeoutFn?: (fn: () => void, ms: number) => number
  clearTimeoutFn?: (id: number) => void
}): HumanViewQualifier
