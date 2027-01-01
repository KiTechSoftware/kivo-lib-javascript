import { isIP } from "node:net";

// RFC 3986 generic syntax. Preserve the original spelling as the identity.
export function validURI(s) {
  if (
    typeof s !== "string" ||
    /[^\x21-\x7e]/.test(s) ||
    !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(s) ||
    /%(?![0-9a-fA-F]{2})/.test(s)
  )
    return false;
  let rest = s.slice(s.indexOf(":") + 1);
  const cut = (text, delimiter) => {
    const i = text.indexOf(delimiter);
    return i < 0 ? [text, null] : [text.slice(0, i), text.slice(i + 1)];
  };
  const query = /^[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$/;
  let part;
  [rest, part] = cut(rest, "#");
  if (part !== null && !query.test(part)) return false;
  [rest, part] = cut(rest, "?");
  if (part !== null && !query.test(part)) return false;
  if (rest.startsWith("//")) {
    let authority;
    [authority, rest] = cut(rest.slice(2), "/");
    rest ??= "";
    const at = authority.indexOf("@");
    if (at >= 0) {
      if (!/^[A-Za-z0-9._~!$&'()*+,;=:%-]*$/.test(authority.slice(0, at)))
        return false;
      authority = authority.slice(at + 1);
    }
    if (authority.startsWith("[")) {
      let host, port;
      [host, port] = cut(authority.slice(1), "]");
      if (port === null || (port && !/^:[0-9]*$/.test(port))) return false;
      if (
        (host.includes("%") || isIP(host) !== 6) &&
        !/^v[0-9a-f]+\.[a-z0-9._~!$&'()*+,;=:-]+$/i.test(host)
      )
        return false;
    } else {
      const [host, port] = cut(authority, ":");
      if (
        !/^[A-Za-z0-9._~!$&'()*+,;=%-]*$/.test(host) ||
        (port !== null && !/^[0-9]*$/.test(port))
      )
        return false;
    }
  }
  return /^[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(rest);
}
