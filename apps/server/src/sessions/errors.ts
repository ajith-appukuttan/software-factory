export class NotFoundError extends Error {
  readonly code = "not_found";
  constructor(what: string) {
    super(`${what} not found`);
  }
}

export class ConflictError extends Error {
  readonly code = "conflict";
}
