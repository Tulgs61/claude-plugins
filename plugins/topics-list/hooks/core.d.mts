// Types of core.mjs for the TypeScript hooks module.
import type { TopicsStatus } from '../types'

export type Status = TopicsStatus
export type RawLine = { raw: string; eol: string; block?: number }
export type ItemLine = { raw: string; eol: string; indent: number; bullet: string; done: boolean; text: string }
export type Line = RawLine | ItemLine
export type Doc = { eol: string; lines: Line[] }
export type Node = {
  index: number
  depth: number
  path: string
  done: boolean
  text: string
  key: string
  children: Node[]
  parent: Node | null
}
export type Result = { ok: string } | { error: string }
export type Op = { op: string; target?: string; parent?: string; text?: string; expect?: string }

export const FILE_NAME: string
export const MAX_DEPTH: number
export const MAX_LINKS: number
export function isItem(line: Line): line is ItemLine
export function parse(text: string): Doc
export function serialize(doc: Doc): string
export function tree(doc: Doc): Node[]
export function flatten(roots: Node[]): Node[]
export function subtreeDone(node: Node): boolean
export function resolve(doc: Doc, target: string, expect?: string | null): { node: Node } | { error: string }
export function add(doc: Doc, args: { text: string; parent?: string | null; expect?: string | null }): Result
export function setDone(doc: Doc, target: string, done: boolean, expect?: string | null): Result
export function rename(doc: Doc, target: string, text: string, expect?: string | null): Result
export function remove(doc: Doc, target: string, expect?: string | null): Result
export function prune(doc: Doc): Result
export function countOf(node: Node): number
export function links(text: string): string[]
export function parseRemote(url: string): { forge: 'github' | 'gitlab'; host: string; path: string } | null
export function githubQuery(tokens: string[]): string | null
export function parseGithub(json: unknown, tokens: string[]): Record<string, Status>
export function githubProblem(json: unknown): string | null
export function gitlabPath(project: string, token: string): string
export function parseGitlab(json: unknown, token: string): Status
export function linkDone(s: Status | undefined): boolean
export function gitlabNotFound(text: string): boolean
export function mergeStatuses(
  old: Record<string, Status>,
  next: Record<string, Status>,
  tokens: string[],
  complete: boolean,
): Record<string, Status>
export function autoTicks(
  doc: Doc,
  statuses: Record<string, Status>,
  seen: Set<string>,
): { path: string; text: string; key: string }[]
export function carrySeen(seen: Set<string>, before: Doc, after: Doc): Set<string>
export function chip(s: Status | undefined): string
export function render(
  doc: Doc,
  opts?: { statuses?: Record<string, Status>; maxLines?: number },
): string
export function counts(doc: Doc): { open: number; done: number }
export const MAX_ITEM_CHARS: number
export function shown(text: string): string
export function fenced(body: string): string
export function promptSection(doc: Doc, file: string, tool: string): string
export function apply(doc: Doc, a: Op): Result
