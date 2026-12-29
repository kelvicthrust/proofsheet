import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { loadPolicy } from './scripts/site-policy.mjs';

const policy = loadPolicy();

// Accessible HTML5-compliant copy button plugin for Expressive Code.
// Avoids @expressive-code/plugin-frames's literal ASCII 0x7f (DEL) in data-code,
// which triggers HTML5 control-character-in-input-stream parse errors.
const html5CopyPlugin = {
  name: 'html5-copy-button',
  baseStyles: `
    .expressive-code figure {
      position: relative;
    }
    .expressive-code .ps-copy-wrap {
      position: absolute;
      inset-block-start: 0.42rem;
      inset-inline-end: 0.5rem;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      z-index: 2;
    }
    .expressive-code .ps-copy-btn {
      font: 600 0.75rem/1 "Libre Franklin", system-ui, -apple-system, sans-serif;
      padding: 0.34rem 0.62rem;
      border-radius: 6px;
      border: 1px solid var(--sl-color-hairline, #c3cbd7);
      background: var(--sl-color-bg, #fdfdfe);
      color: var(--sl-color-gray-1, #141a2b);
      cursor: pointer;
    }
    .expressive-code .ps-copy-btn:hover {
      background: var(--sl-color-accent-low, #e7ebfd);
      color: var(--sl-color-accent-high, #1f2f9f);
      border-color: var(--sl-color-accent, #2b40cf);
    }
    .expressive-code .ps-copy-btn:focus-visible {
      outline: 2px solid var(--sl-color-accent, #2b40cf);
      outline-offset: 2px;
    }
    .expressive-code .ps-copy-status {
      font: 600 0.72rem/1 "IBM Plex Mono", ui-monospace, monospace;
      color: var(--sl-color-gray-2, #3e475a);
    }
  `,
  jsModules: [
    `document.addEventListener('click', async (event) => {
      const btn = event.target instanceof Element ? event.target.closest('.ps-copy-btn') : null;
      if (!btn) return;
      const figure = btn.closest('figure');
      const code = figure?.querySelector('pre code');
      if (!code) return;
      const text = Array.from(code.querySelectorAll('.ec-line')).map((l) => l.textContent ?? '').join('\\n') || code.textContent || '';
      const status = btn.parentElement?.querySelector('.ps-copy-status');
      try {
        await navigator.clipboard.writeText(text);
        if (status) status.textContent = 'Copied';
        setTimeout(() => { if (status) status.textContent = ''; }, 1800);
      } catch {
        if (status) status.textContent = 'Copy unavailable';
      }
    });`,
  ],
  hooks: {
    postprocessRenderedBlock({ renderData }) {
      const ast = renderData.blockAst;
      if (!ast || !Array.isArray(ast.children)) return;
      for (const child of ast.children) {
        if (child && child.type === 'element' && child.tagName === 'pre') {
          child.properties = { ...(child.properties ?? {}), tabindex: 0 };
        }
      }
      ast.children.push({
        type: 'element',
        tagName: 'div',
        properties: { className: ['ps-copy-wrap'] },
        children: [
          {
            type: 'element',
            tagName: 'span',
            properties: { className: ['ps-copy-status'], ariaLive: 'polite' },
            children: [],
          },
          {
            type: 'element',
            tagName: 'button',
            properties: {
              type: 'button',
              className: ['ps-copy-btn'],
              ariaLabel: 'Copy code to clipboard',
            },
            children: [{ type: 'text', value: 'Copy' }],
          },
        ],
      });
    },
  },
};

const googleFontsHead = [
  { tag: 'link', attrs: { rel: 'preconnect', href: 'https://fonts.googleapis.com' } },
  {
    tag: 'link',
    attrs: { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
  },
  {
    tag: 'link',
    attrs: {
      rel: 'stylesheet',
      href: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Libre+Franklin:wght@400;500;600;700&family=Newsreader:opsz,wght@6..72,400;6..72,500;6..72,600&display=swap',
    },
  },
];

export default defineConfig({
  // Starlight generates a sitemap only when `site` is configured (listed public builds).
  ...(policy.indexing === 'listed' ? { site: policy.siteUrl } : {}),
  base: policy.base,
  trailingSlash: 'always',
  prerenderConflictBehavior: 'error',
  integrations: [
    starlight({
      title: policy.title,
      logo: {
        src: './src/assets/logo.svg',
        alt: 'Proofsheet',
      },
      description:
        'Private, host-local browser review tool for one reviewer and local coding agents.',
      favicon: '/favicon.svg',
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/kelvicthrust/proofsheet',
        },
      ],
      customCss: ['./src/styles/custom.css'],
      components: {
        Header: './src/components/Header.astro',
        Footer: './src/components/Footer.astro',
        TableOfContents: './src/components/FloatingContents.astro',
        Search: './src/components/Search.astro',
      },
      expressiveCode: {
        frames: { showCopyToClipboardButton: false },
        plugins: [html5CopyPlugin],
      },
      head: [
        ...googleFontsHead,
        ...(policy.indexing === 'unlisted'
          ? [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex,nofollow' } }]
          : []),
      ],
      pagefind: true,
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Quickstart', slug: 'guides/quickstart' },
            { label: "Review an Agent's Work", slug: 'guides/reviewing' },
          ],
        },
        {
          label: 'Core Workflows',
          items: [
            { label: 'Authoring Packets', slug: 'guides/authoring-packets' },
            { label: 'Previews & Annotations', slug: 'guides/previews-and-annotations' },
            { label: 'Whiteboards & Diagnostics', slug: 'guides/whiteboards-and-diagnostics' },
            { label: 'Remote Access & Security', slug: 'guides/remote-access-and-security' },
            { label: 'Recovery & Operations', slug: 'guides/recovery-and-operations' },
            { label: 'Agent Integration', slug: 'guides/agent-integration' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'CLI Reference', slug: 'generated/cli-reference' },
            { label: 'Playbooks & Design Guide', slug: 'generated/playbooks' },
            { label: 'Host HTTP API', slug: 'generated/http-api' },
            { label: 'Build & Runtime Version', slug: 'generated/version' },
          ],
        },
        {
          label: 'Advanced',
          items: [
            { label: 'Building from Source', slug: 'guides/building-from-source' },
          ],
        },
      ],
    }),
  ],
});
