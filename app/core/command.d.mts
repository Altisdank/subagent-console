/** What a shell command does, in a form that can be said in plain words. */
export type CommandKind = { kind: string; file?: string; files?: string[]; host?: string; text: string }
export declare function readCommand(command: string): CommandKind | null
/** Short enough to be read as it is. */
export declare function isShort(command: string): boolean
/** Does this text look like a command, rather than words about one? */
export declare function looksLikeCommand(text: string): boolean
