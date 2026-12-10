import { error } from "@sveltejs/kit"

import { getContent } from "$lib/docs/content"
import { pageBrand, pageHeadingIcon } from "$lib/docs/icons"
import { depthForPath } from "$lib/docs/link-target"
import { getHeadings, renderMarkdown } from "$lib/docs/markdown"
import { docsPages, getBreadcrumbs, getDocsPage, getPrevNext } from "$lib/docs/nav"

export const prerender = true

export function entries() {
  return docsPages.map((page) => ({ path: page.path }))
}

export async function load({ params }) {
  const path = (params.path ?? "").replace(/\/+$/, "")
  if (path === "") throw error(404, "Not found")

  const page = getDocsPage(path)
  if (!page) throw error(404, "Not found")

  const source = getContent(path)
  if (!source) throw error(404, "Not found")

  const html = await renderMarkdown(source, {
    depth: depthForPath(path),
    glanceIcon: pageBrand(path)
  })
  const headings = getHeadings(html)
  const { prev, next } = getPrevNext(path)

  return {
    page,
    html,
    headings,
    prev,
    next,
    breadcrumbs: getBreadcrumbs(path),
    icon: pageHeadingIcon(path)
  }
}
