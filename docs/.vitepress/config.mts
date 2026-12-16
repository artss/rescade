import { defineConfig, type DefaultTheme } from "vitepress";

// The docs site, published to https://artss.github.io/rescade/ by .github/workflows/docs.yaml.
// English is at the root, each translation under /<lang>/ with the same file names (docs/de/guide/install.md);
// a translated page keeps the English anchors of its headings ({#...}), so links between pages stay the same.

/** The words of one language of the site; the page list is shared, so every language has the same sidebar. */
interface Words {
  guide: string;
  reference: string;
  pages: Record<string, string>;
}

const PAGES = {
  guide: ["introduction", "install", "configuration", "backends", "postgres", "runs", "restore", "notifications", "web-ui", "homepage"],
  reference: ["config", "daemon", "cli", "api"],
} as const;

function nav(prefix: string, w: Words): DefaultTheme.NavItem[] {
  return [
    { text: w.guide, link: `${prefix}/guide/introduction`, activeMatch: `^${prefix}/guide/` },
    { text: w.reference, link: `${prefix}/reference/config`, activeMatch: `^${prefix}/reference/` },
  ];
}

function sidebar(prefix: string, w: Words): DefaultTheme.SidebarItem[] {
  return (["guide", "reference"] as const).map((section) => ({
    text: w[section],
    items: PAGES[section].map((page) => ({ text: w.pages[`${section}/${page}`]!, link: `${prefix}/${section}/${page}` })),
  }));
}

const EN: Words = {
  guide: "Guide",
  reference: "Reference",
  pages: {
    "guide/introduction": "Introduction",
    "guide/install": "Installation",
    "guide/configuration": "Configuration",
    "guide/backends": "restic backends",
    "guide/postgres": "PostgreSQL databases",
    "guide/runs": "How runs behave",
    "guide/restore": "Restoring",
    "guide/notifications": "Notifications",
    "guide/web-ui": "Web interface",
    "guide/homepage": "Homepage widget",
    "reference/config": "Config files",
    "reference/daemon": "Daemon settings",
    "reference/cli": "Command line",
    "reference/api": "HTTP API",
  },
};

const UK: Words = {
  guide: "Посібник",
  reference: "Довідник",
  pages: {
    "guide/introduction": "Вступ",
    "guide/install": "Встановлення",
    "guide/configuration": "Конфігурація",
    "guide/backends": "Бекенди restic",
    "guide/postgres": "Бази PostgreSQL",
    "guide/runs": "Як проходять запуски",
    "guide/restore": "Відновлення",
    "guide/notifications": "Сповіщення",
    "guide/web-ui": "Вебінтерфейс",
    "guide/homepage": "Віджет для homepage",
    "reference/config": "Файли конфігурації",
    "reference/daemon": "Налаштування демона",
    "reference/cli": "Командний рядок",
    "reference/api": "HTTP API",
  },
};

const DE: Words = {
  guide: "Anleitung",
  reference: "Referenz",
  pages: {
    "guide/introduction": "Einführung",
    "guide/install": "Installation",
    "guide/configuration": "Konfiguration",
    "guide/backends": "restic-Backends",
    "guide/postgres": "PostgreSQL-Datenbanken",
    "guide/runs": "Wie Läufe ablaufen",
    "guide/restore": "Wiederherstellen",
    "guide/notifications": "Benachrichtigungen",
    "guide/web-ui": "Weboberfläche",
    "guide/homepage": "Homepage-Widget",
    "reference/config": "Konfigurationsdateien",
    "reference/daemon": "Daemon-Einstellungen",
    "reference/cli": "Kommandozeile",
    "reference/api": "HTTP-API",
  },
};

const EDIT_PATTERN = "https://github.com/artss/rescade/edit/main/docs/:path";

export default defineConfig({
  title: "rescade",
  base: "/rescade/",
  cleanUrls: true,
  lastUpdated: true,
  // design notes for the project itself, in Russian; not part of the user docs
  srcExclude: ["DESIGN.md"],
  head: [["meta", { name: "theme-color", content: "#3c8772" }]],
  locales: {
    root: {
      label: "English",
      lang: "en",
      description: "Cascades of restic commands on a schedule, described in YAML",
      themeConfig: {
        nav: nav("", EN),
        sidebar: sidebar("", EN),
        editLink: { pattern: EDIT_PATTERN, text: "Edit this page on GitHub" },
        footer: { message: "Released under the Apache License 2.0.", copyright: "Copyright 2026 Arts" },
      },
    },
    uk: {
      label: "Українська",
      lang: "uk",
      link: "/uk/",
      description: "Каскади команд restic за розкладом, описані в YAML",
      themeConfig: {
        nav: nav("/uk", UK),
        sidebar: sidebar("/uk", UK),
        editLink: { pattern: EDIT_PATTERN, text: "Редагувати сторінку на GitHub" },
        footer: { message: "Поширюється за ліцензією Apache 2.0.", copyright: "Copyright 2026 Arts" },
        outline: { label: "На цій сторінці" },
        docFooter: { prev: "Попередня сторінка", next: "Наступна сторінка" },
        lastUpdated: { text: "Оновлено" },
        langMenuLabel: "Змінити мову",
        returnToTopLabel: "Нагору",
        sidebarMenuLabel: "Меню",
        darkModeSwitchLabel: "Тема",
        lightModeSwitchTitle: "Світла тема",
        darkModeSwitchTitle: "Темна тема",
        skipToContentLabel: "Перейти до змісту",
        notFound: {
          title: "СТОРІНКУ НЕ ЗНАЙДЕНО",
          quote: "Такої сторінки немає: можливо, посилання застаріло.",
          linkLabel: "на головну",
          linkText: "На головну",
        },
      },
    },
    de: {
      label: "Deutsch",
      lang: "de",
      link: "/de/",
      description: "Kaskaden von restic-Befehlen nach Zeitplan, beschrieben in YAML",
      themeConfig: {
        nav: nav("/de", DE),
        sidebar: sidebar("/de", DE),
        editLink: { pattern: EDIT_PATTERN, text: "Diese Seite auf GitHub bearbeiten" },
        footer: { message: "Veröffentlicht unter der Apache License 2.0.", copyright: "Copyright 2026 Arts" },
        outline: { label: "Auf dieser Seite" },
        docFooter: { prev: "Vorherige Seite", next: "Nächste Seite" },
        lastUpdated: { text: "Zuletzt aktualisiert" },
        langMenuLabel: "Sprache ändern",
        returnToTopLabel: "Nach oben",
        sidebarMenuLabel: "Menü",
        darkModeSwitchLabel: "Darstellung",
        lightModeSwitchTitle: "Helles Design",
        darkModeSwitchTitle: "Dunkles Design",
        skipToContentLabel: "Zum Inhalt springen",
        notFound: {
          title: "SEITE NICHT GEFUNDEN",
          quote: "Diese Seite gibt es nicht: Vielleicht ist der Link veraltet.",
          linkLabel: "zur Startseite",
          linkText: "Zur Startseite",
        },
      },
    },
  },
  themeConfig: {
    socialLinks: [{ icon: "github", link: "https://github.com/artss/rescade" }],
    search: {
      provider: "local",
      options: {
        locales: {
          de: {
            translations: {
              button: { buttonText: "Suchen", buttonAriaLabel: "Suchen" },
              modal: {
                displayDetails: "Details anzeigen",
                resetButtonTitle: "Suche zurücksetzen",
                backButtonTitle: "Suche schließen",
                noResultsText: "Keine Ergebnisse für",
                footer: { selectText: "auswählen", navigateText: "navigieren", closeText: "schließen" },
              },
            },
          },
          uk: {
            translations: {
              button: { buttonText: "Пошук", buttonAriaLabel: "Пошук" },
              modal: {
                displayDetails: "Показати подробиці",
                resetButtonTitle: "Очистити запит",
                backButtonTitle: "Закрити пошук",
                noResultsText: "Нічого не знайдено за запитом",
                footer: { selectText: "вибрати", navigateText: "перейти", closeText: "закрити" },
              },
            },
          },
        },
      },
    },
  },
});
