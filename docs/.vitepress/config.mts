import { defineConfig } from "vitepress";

// The docs site, published to https://artss.github.io/rescade/ by .github/workflows/docs.yaml.
export default defineConfig({
  title: "rescade",
  description: "Cascades of restic commands on a schedule, described in YAML",
  base: "/rescade/",
  lang: "en",
  cleanUrls: true,
  lastUpdated: true,
  // design notes for the project itself, in Russian; not part of the user docs
  srcExclude: ["DESIGN.md"],
  head: [["meta", { name: "theme-color", content: "#3c8772" }]],
  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/introduction", activeMatch: "/guide/" },
      { text: "Reference", link: "/reference/config", activeMatch: "/reference/" },
    ],
    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "Introduction", link: "/guide/introduction" },
          { text: "Installation", link: "/guide/install" },
          { text: "Configuration", link: "/guide/configuration" },
          { text: "restic backends", link: "/guide/backends" },
          { text: "PostgreSQL databases", link: "/guide/postgres" },
          { text: "How runs behave", link: "/guide/runs" },
          { text: "Restoring files", link: "/guide/restore" },
          { text: "Notifications", link: "/guide/notifications" },
          { text: "Web interface", link: "/guide/web-ui" },
          { text: "Homepage widget", link: "/guide/homepage" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "Config files", link: "/reference/config" },
          { text: "Daemon settings", link: "/reference/daemon" },
          { text: "Command line", link: "/reference/cli" },
          { text: "HTTP API", link: "/reference/api" },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/artss/rescade" }],
    editLink: {
      pattern: "https://github.com/artss/rescade/edit/main/docs/:path",
      text: "Edit this page on GitHub",
    },
    search: { provider: "local" },
    footer: {
      message: "Released under the Apache License 2.0.",
      copyright: "Copyright 2026 Arts",
    },
  },
});
