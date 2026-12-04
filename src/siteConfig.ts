export function approvedBaseUrl(value: string | undefined, development = false): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const loopback = development && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash ||
      !url.pathname.endsWith("/")
    ) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

const development = process.env.NODE_ENV === "development";
export const configuredSite = approvedBaseUrl(process.env.REACT_APP_SITE_BASE_URL, development);

export function siteBasePath(): string {
  if (configuredSite) return configuredSite.pathname;
  if (development) return "/";
  const publicUrl = process.env.PUBLIC_URL;
  if (!publicUrl || publicUrl === ".") return "/book-club/";
  try {
    const path = new URL(publicUrl, window.location.origin).pathname;
    return path.endsWith("/") ? path : path + "/";
  } catch {
    return "/book-club/";
  }
}
