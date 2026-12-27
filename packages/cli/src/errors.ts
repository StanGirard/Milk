export class CliError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function fail(code: string, message: string): never {
  throw new CliError(code, message);
}
