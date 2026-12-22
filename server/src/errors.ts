export class HttpError extends Error {
  /** `code` : identifiant stable quand l'interface doit réagir à une erreur précise. */
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}
