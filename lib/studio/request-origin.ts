/** Browser Fetch Metadata prevents cross-origin forms from using ambient cookies.
 * Requests without this browser-controlled header remain supported for older
 * clients; individual routes still enforce authentication and ownership. */
export function rejectsCrossOriginMutation(method: string, headers: Pick<Headers, "get">): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return false;
  const site = headers.get("sec-fetch-site")?.toLowerCase();
  return site === "cross-site" || site === "same-site";
}
