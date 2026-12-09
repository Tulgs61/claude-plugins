// The $.state contract of the topics-list plugin: what the panel draws from.

export type TopicsStatus = {
  kind: 'issue' | 'pr'
  state: 'open' | 'closed' | 'merged' | 'not_planned' | 'missing'
  ci?: 'pass' | 'fail' | 'pending'
  review?: 'approved' | 'changes' | 'required'
  draft?: boolean
}

/**
 * What the input row at the bottom of the panel does on Enter. Entries are named by key (their
 * text and their ancestors'), never by path, which shifts when the list changes.
 */
export type TopicsMode =
  | { kind: 'add'; parent: string | null }
  | { kind: 'rename'; key: string; text: string }

export type TopicsView = {
  /** TOPICS.md's text; null while the file does not exist. */
  text: string | null
  /** Absolute path of TOPICS.md, once known. */
  file: string | null
  /** Live state per link token (`#12`, `!3`). */
  statuses: Record<string, TopicsStatus>
  /** Why statuses are missing, if they are. */
  note: string | null
  /** Keys of unfolded entries. */
  expanded: string[]
  mode: TopicsMode
  /** Key of the entry waiting for a delete confirmation. */
  confirm: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'topics-list': { view: Shaped<TopicsView> }
  }
}
