// Names the other runtime sources define. All sources share one scope.
declare function sonicEmbedded(): boolean;
declare function termuxPackages(report: (detail?: string) => void, args: string[]): Promise<unknown>;
declare function termuxLaunch(program: string, args: string[]): [string, string[]];
declare function termuxExec(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
declare const setupProgress: {send(harness: string, data: {label: string; detail?: string}): void};
