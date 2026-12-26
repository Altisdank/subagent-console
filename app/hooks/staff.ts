// The name and the job each subagent has in the pods, the same as on the web
// page: app/web/ui/pods.mjs holds the same two tables. test/words.test.mjs
// compares them.
import type { ConsoleAgent } from '../types'
import { words } from './strings'

const NAMES = 'Alva Bo Cleo Dex Edda Finn Gia Hugo Ines Jory Kaya Liv Milo Nell Otis Pia Quin Remy Suki Teo Una Vera Wim Yara Zane Ada Beck Cora Dov Elio Faye Gus Hana Ivo Juno Kit Lena Mika Noor Odin Posy Rafa Sami Tove Uma Vito Wren Zoe'.split(' ')
// The first line that fits the task names the job.
const JOBS = [
  ['tester', /\b(tests?|testing|qa|e2e)\b/], ['lookout', /\b(watch|monitor|keep an eye|logs?)\b/], ['reviewer', /\b(review|audit|security|verify|check|validate|critic)/],
  ['designer', /\b(design|css|styles?|layout|ui|ux|icons?|logo)\b/], ['writer', /\b(translat\w*|docs?|documentation|readme|e?mails?|texts?|copy|article)\b/],
  ['scout', /\b(explore|find|map|search|scout|locate|look for)\b/], ['researcher', /\b(research|read|study|investigate|compare|learn)/],
  ['fixer', /\b(fix|clean|repair|debug|migrat|refactor|remove)/], ['builder', /\b(build|write|implement|add|create|make|code|update|set up)\b/],
] as const

export type Staff = { name: string; job: string }

const jobOf = (agent: ConsoleAgent): string => {
  const find = (text: string) => JOBS.find(([, pattern]) => pattern.test(text.toLowerCase()))?.[0]

  return words.pods[`job_${find(agent.name) ?? find(agent.type) ?? 'helper'}`]
}

/** Everybody by id, named in the order they started, so that nobody changes name. */
export const staffOf = (agents: readonly ConsoleAgent[]): Map<string, Staff> =>
  new Map(
    [...agents]
      .sort(
        (a, b) =>
          (a.startedAt ?? Number.MAX_VALUE) - (b.startedAt ?? Number.MAX_VALUE) || (a.id < b.id ? -1 : 1),
      )
      .map((agent, at) => {
        const again = Math.floor(at / NAMES.length)

        return [
          agent.id,
          { name: `${NAMES[at % NAMES.length]}${again > 0 ? ` ${again + 1}` : ''}`, job: jobOf(agent) },
        ]
      }),
  )
