const glancePattern = /<h2 id="at-a-glance"[^>]*>At a glance<\/h2>\s*(<ul>[\s\S]*?<\/ul>)/

// Replace the authored At a glance section with the alert markup.
// The replacement must be a function: the list can contain escaped code such as
// `scrypt$<salt>$<hash>`, which becomes `scrypt$&lt;salt&gt;` and would be read
// as a `$&` insertion pattern by String.replace.
export function renderGlance(html: string, buildAlert: (list: string) => string) {
  const glance = glancePattern.exec(html)
  if (glance === null) return html

  const list = (glance[1] ?? "").replace(/^<ul>/, '<ul role="list">')
  return html.replace(glance[0], () => buildAlert(list))
}
