export type Log = (line: string) => void;
/** A development frontend served by the stack from a directory of the SAI checkout. */
export interface Frontend {
    origin: string;
    directory: string;
}
/** The Authorization Agent UI is part of every SAI development stack. */
export declare const authorizationUi: Frontend;
/** The example application of the SAI development stack; replaceable via `applications`. */
export declare const vuejectron: Frontend;
export interface StackOptions {
    root: string;
    upstream: string;
    /** Applications to wait for and warm besides the Authorization UI. Default: the stack's Vuejectron. */
    applications?: Frontend[];
    hostIp?: string;
    caroot?: string;
    project?: string;
    envFile?: string;
    signal?: AbortSignal;
}
export interface RunOptions {
    cwd?: string;
    onLine?: Log;
    signal?: AbortSignal;
    timeoutMs?: number;
}
export declare const services: string[];
/** Shared infrastructure only; no browser state or scenario-specific policy. */
export declare function createSaiRuntime(options: StackOptions): {
    run: (file: string, args: string[], settings?: RunOptions) => Promise<string>;
    compose: (args: string[], onLine?: Log, signal?: AbortSignal) => Promise<string>;
    upstreamNode: (args: string[], onLine?: Log) => Promise<string>;
    checkSetup: () => void;
    traefikSpki: () => string;
    probe: (url: string, cookie?: string) => Promise<number | undefined>;
    fetchText: (url: string, accept: string, hops?: number) => Promise<string>;
    waitReady: (timeoutMs?: number) => Promise<void>;
    stackRunning: () => Promise<boolean>;
    isSeeded: (cookie: string) => Promise<boolean>;
    temporalIdle: (quietMs: number, since?: Date) => Promise<boolean>;
    seed: (log: Log) => Promise<void>;
    resetWorld: (log: Log) => Promise<void>;
    setup: (log: Log) => Promise<void>;
    warmFrontendAssets: (log: Log) => Promise<void>;
    composeFiles: string[];
    reclaimOwnership: (log?: Log) => Promise<void>;
};
