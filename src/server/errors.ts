export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "invalid",
  ) {
    super(message)
  }
}
export function demand(
  condition: unknown,
  message: string,
  status = 400,
  code = "invalid",
): asserts condition {
  if (!condition) throw new Problem(message, status, code)
}
export const offline = (service: string) =>
  new Problem(
    service + " couldn’t be reached. Try again or ask the server admin to check the connection.",
    503,
    "offline",
  )
