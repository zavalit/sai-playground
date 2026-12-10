/** Subprocess failure that keeps raw stdout/stderr off Error.message so logs stay bounded and clean. */
export declare class OwnedProcessError extends Error {
    readonly command: string;
    readonly exitCode: number | null;
    readonly output: string;
    constructor(command: string, exitCode: number | null, output: string);
}
export type ProcessOptions = Readonly<{
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    timeoutMs?: number;
    graceMs?: number;
    killWaitMs?: number;
    input?: string;
    stdoutOnly?: boolean;
    onOutput?: (data: string) => void;
}>;
/** Stop an already-verified process group, including descendants whose leader has exited. */
export declare function stopProcessGroup(pid: number, { graceMs, killWaitMs }?: Readonly<{
    graceMs?: number;
    killWaitMs?: number;
}>): Promise<void>;
/** Own a detached process group. Cancellation is bounded even when the child ignores SIGTERM. */
export declare function runOwnedProcess(command: string, args: readonly string[], options?: ProcessOptions): Promise<string>;
/** Turns output chunks into whole, non-blank lines without terminal escape codes. `flush` delivers an unterminated last line. */
export declare function lineReader(onLine: (line: string) => void): Readonly<{
    write(chunk: string): void;
    flush(): void;
}>;
