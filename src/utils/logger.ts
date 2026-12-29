/**
 * Use this to register your own logger
 * @param _logger
 */
export function registerLogger(_logger: ILogger): void {
    logger = _logger
}

interface ILogger {
    warn(...args:unknown[]):void
    error(...args:unknown[]):void
    log(...args:unknown[]):void
    info(...args:unknown[]):void
}

export let logger: ILogger = console