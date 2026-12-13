/** A precondition only. Authorize and attribute writes using the server session. */
export const EXPECTED_ACTOR = "x-sme-expected-actor";

export function matchesExpectedActor(request: Request, userId: string, required = false) {
  const expected = request.headers.get(EXPECTED_ACTOR);
  return expected === null ? !required : expected === userId;
}
