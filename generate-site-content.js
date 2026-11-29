'use strict';

const fs = require('fs');
const path = require('path');
const { commitFileTransaction } = require('./scripts/generation-transaction.js');
const { renderProfileContacts } = require('./scripts/profile-card.js');
const { renderPreferenceSwitch } = require('./scripts/preference-switch-markup.js');
const { optimizeMediaMarkup } = require('./scripts/media-markup.js');
const mediaManifest = require('./assets/data/media-manifest.json');
const {
  siteProfile,
  siteProjects,
  homepageWork,
  standalonePages,
  translations,
  splitProjectContent,
  validateSiteData
} = require('./assets/js/site-data.js');

validateSiteData();

const rootDir = __dirname;
const checkMode = process.argv.includes('--check');
const listMode = process.argv.includes('--list-files');
const changedFiles = [];
const pendingWrites = [];

const projectPages = Object.entries(siteProjects).map(([key, project]) => ({
  key,
  ...project
}));

const requiredIndexTranslationCounts = Object.fromEntries(`
  accessibility.skipToContent about.currentProject about.intro about.title blog.title
  contact.and contact.apply contact.email contact.employer contact.formTitle
  contact.fullName contact.emailAddress contact.message contact.hongKong contact.location contact.organization contact.privacyPolicy
  contact.recaptchaIntro contact.sendMessage contact.terms contact.title
  footer.backToTop nav.about nav.blog nav.contact nav.menu nav.projects nav.publications
  nav.resume profile.title project.borderless.title project.cuBrick.title
  project.exoskeleton.title project.footController.title project.knowTouch.title
  project.microwave.title project.cdpr.title project.spray.title
  project.tapper.title projectPreview.title projects.dashboard projects.moreTools projects.title
  publications.cuBrick.abstract publications.cuBrick.authors publications.cuBrick.info publications.cuBrick.title
  publications.title resume.bsc.project resume.bsc.title resume.education
  resume.experience resume.graduateExecutive resume.graduateExecutive.project
  resume.mechanicalEngineer resume.mechanicalEngineer.projects resume.msc.project
  resume.msc.title resume.projectEngineer resume.projectEngineer.projects
  resume.summerInternship resume.summerInternship.project resume.title
  service.hardware.text service.hardware.title service.management.text
  service.management.title service.research.text service.research.title
  service.software.text service.software.title service.title sidebar.contacts
`.trim().split(/\s+/).map((key) => [key, 1]));

Object.assign(requiredIndexTranslationCounts, {
  'filters.all': 4,
  'filters.hardware': 6,
  'filters.management': 6,
  'filters.selectCategory': 2,
  'filters.software': 3,
  [`project.${homepageWork.current}.title`]: 2,
  'projectPreview.cuBrick': 1,
  'projectPreview.exoskeleton': 1,
  'projectPreview.knowTouch': 1,
  'projectPreview.spray': 1,
  'projectPreview.tapper': 1,
  'projectPreview.borderless': 1,
  'homepage.title': 1,
  'homepage.intro': 1,
  'homepage.exoskeleton': 1,
  'homepage.knowTouch': 1,
  'homepage.spray': 1,
  'homepage.borderless': 1,
  'homepage.activate': 2,
  'homepage.drag': 2,
  'homepage.photo': 2,
  'homepage.instructions': 2,
  'homepage.explore': 2,
  'homepage.project': 2,
  'publications.filters.conference': 2,
  'publications.filters.journal': 2
});

const voidElements = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

function getAttribute(openTag, attributeName) {
  const pattern = new RegExp(
    `\\s${escapeRegExp(attributeName)}\\s*=\\s*(["'])([\\s\\S]*?)\\1`,
    'i'
  );
  const match = openTag.match(pattern);
  return match ? match[2] : null;
}

function hasAttribute(openTag, attributeName) {
  const pattern = new RegExp(`\\s${escapeRegExp(attributeName)}(?=\\s|=|\\/?>)`, 'i');
  return pattern.test(openTag);
}

function setAttribute(openTag, attributeName, value) {
  const escapedValue = escapeAttribute(value);
  const pattern = new RegExp(
    `(\\s${escapeRegExp(attributeName)}\\s*=\\s*)(["'])([\\s\\S]*?)\\2`,
    'i'
  );

  if (pattern.test(openTag)) {
    return openTag.replace(pattern, (match, prefix) => `${prefix}"${escapedValue}"`);
  }

  return openTag.replace(/(\s*\/?>)$/, ` ${attributeName}="${escapedValue}"$1`);
}

function hasClass(openTag, className) {
  const classValue = getAttribute(openTag, 'class');
  return classValue ? classValue.split(/\s+/).includes(className) : false;
}

function findOpeningTags(html, predicate) {
  const matches = [];
  const pattern = /<([A-Za-z][\w:-]*)\b[^>]*>/g;
  let match;

  while ((match = pattern.exec(html)) !== null) {
    if (predicate(match[0], match[1])) {
      matches.push({
        tagName: match[1].toLowerCase(),
        openStart: match.index,
        openEnd: pattern.lastIndex,
        openTag: match[0]
      });
    }
  }

  return matches;
}

function findElementRange(html, opening) {
  if (voidElements.has(opening.tagName) || /\/\s*>$/.test(opening.openTag)) {
    return { ...opening, closeStart: opening.openEnd, closeEnd: opening.openEnd };
  }

  const tagPattern = new RegExp(
    `<\\/?${escapeRegExp(opening.tagName)}\\b[^>]*>`,
    'gi'
  );
  tagPattern.lastIndex = opening.openEnd;
  let depth = 1;
  let match;

  while ((match = tagPattern.exec(html)) !== null) {
    const isClosingTag = /^<\s*\//.test(match[0]);
    const isSelfClosingTag = /\/\s*>$/.test(match[0]);

    if (isClosingTag) {
      depth -= 1;
      if (depth === 0) {
        return {
          ...opening,
          closeStart: match.index,
          closeEnd: tagPattern.lastIndex
        };
      }
    } else if (!isSelfClosingTag) {
      depth += 1;
    }
  }

  throw new Error(`Could not find closing </${opening.tagName}> tag.`);
}

function findElements(html, predicate) {
  return findOpeningTags(html, predicate).map((opening) => findElementRange(html, opening));
}

function replaceElements(html, predicate, expectedCount, updateElement, label) {
  const elements = findElements(html, predicate);
  if (elements.length !== expectedCount) {
    throw new Error(`${label}: expected ${expectedCount} element(s), found ${elements.length}.`);
  }

  let output = html;
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    const closingTag = output.slice(element.closeStart, element.closeEnd);
    const currentInner = output.slice(element.openEnd, element.closeStart);
    const updated = updateElement({
      index,
      openTag: element.openTag,
      inner: currentInner,
      closingTag
    });
    const replacement = `${updated.openTag ?? element.openTag}${updated.inner ?? currentInner}${updated.closingTag ?? closingTag}`;
    output = output.slice(0, element.openStart) + replacement + output.slice(element.closeEnd);
  }

  return output;
}

function replaceElementsByClass(html, tagName, className, expectedCount, updateElement, label) {
  return replaceElements(
    html,
    (openTag, foundTagName) =>
      (!tagName || foundTagName.toLowerCase() === tagName.toLowerCase()) && hasClass(openTag, className),
    expectedCount,
    updateElement,
    label
  );
}

function retagOpeningTag(openTag, tagName) {
  return openTag.replace(/^<([A-Za-z][\w:-]*)/, `<${tagName}`);
}

function lineIndentAt(html, index) {
  const lineStart = html.lastIndexOf('\n', index - 1) + 1;
  return html.slice(lineStart, index).match(/^\s*/)[0];
}

function dedent(value) {
  const lines = String(value).replace(/\r\n/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const indents = lines
    .filter((line) => line.trim())
    .map((line) => line.match(/^\s*/)[0].length);
  const minimumIndent = indents.length ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(minimumIndent)).join('\n');
}

function formatBlock(value, parentIndent, eol, generatedComment) {
  const source = generatedComment
    ? `<!-- ${generatedComment} -->\n${dedent(value)}`
    : dedent(value);
  const childIndent = `${parentIndent}  `;
  const body = source
    .split('\n')
    .map((line) => line.trim() ? `${childIndent}${line}` : '')
    .join(eol);
  return `${eol}${body}${eol}${parentIndent}`;
}

function updateSingleOpeningTag(html, predicate, updateTag, label) {
  const openings = findOpeningTags(html, predicate);
  if (openings.length !== 1) {
    throw new Error(`${label}: expected one opening tag, found ${openings.length}.`);
  }

  const opening = openings[0];
  const updatedTag = updateTag(opening.openTag);
  return html.slice(0, opening.openStart) + updatedTag + html.slice(opening.openEnd);
}

function ensureAccessibleShell(html, fileLabel, eol) {
  if (!findOpeningTags(html, (openTag) => hasClass(openTag, 'skip-link')).length) {
    const bodies = findOpeningTags(html, (openTag, tagName) => tagName.toLowerCase() === 'body');
    if (bodies.length !== 1) {
      throw new Error(`${fileLabel}: expected one body element.`);
    }
    const body = bodies[0];
    const bodyIndent = lineIndentAt(html, body.openStart);
    const childIndent = `${bodyIndent}  `;
    const skipLink = `${eol}${childIndent}<a class="skip-link" href="#content-start" data-i18n="accessibility.skipToContent">Skip to main content</a>`;
    html = html.slice(0, body.openEnd) + skipLink + html.slice(body.openEnd);
  }

  html = updateSingleOpeningTag(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'nav' && hasClass(openTag, 'navbar'),
    (openTag) => {
      let updatedTag = setAttribute(openTag, 'data-mobile-nav', '');
      updatedTag = setAttribute(updatedTag, 'data-i18n-aria-label', 'nav.primary');
      return setAttribute(updatedTag, 'aria-label', translations.en['nav.primary']);
    },
    `${fileLabel} primary navigation`
  );

  html = updateSingleOpeningTag(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'div' && hasClass(openTag, 'navbar-scroll'),
    (openTag) => {
      let updatedTag = setAttribute(openTag, 'id', 'primary-navigation');
      return setAttribute(updatedTag, 'data-mobile-nav-panel', '');
    },
    `${fileLabel} navigation panel`
  );

  if (!findOpeningTags(html, (openTag) => hasAttribute(openTag, 'data-mobile-nav-btn')).length) {
    const panels = findOpeningTags(
      html,
      (openTag, tagName) => tagName.toLowerCase() === 'div' && hasClass(openTag, 'navbar-scroll')
    );
    const panel = panels[0];
    const indent = lineIndentAt(html, panel.openStart);
    const button = [
      '<button',
      `${indent}  class="navbar-menu-btn"`,
      `${indent}  type="button"`,
      `${indent}  aria-expanded="false"`,
      `${indent}  aria-controls="primary-navigation"`,
      `${indent}  aria-label="${escapeAttribute(translations.en['nav.menu'])}"`,
      `${indent}  data-i18n-aria-label="nav.menu"`,
      `${indent}  data-mobile-nav-btn=""`,
      `${indent}>`,
      `${indent}  <ion-icon name="menu-outline" aria-hidden="true"></ion-icon>`,
      `${indent}  <span data-i18n="nav.menu">${escapeHtml(translations.en['nav.menu'])}</span>`,
      `${indent}</button>`,
      '',
      indent
    ].join(eol);
    html = html.slice(0, panel.openStart) + button + html.slice(panel.openStart);
  }

  html = updateSingleOpeningTag(
    html,
    (openTag) => hasAttribute(openTag, 'data-sidebar-btn'),
    (openTag) => {
      let updatedTag = setAttribute(openTag, 'aria-expanded', 'false');
      updatedTag = setAttribute(updatedTag, 'aria-controls', 'sidebar-contact-details');
      updatedTag = setAttribute(updatedTag, 'data-i18n-aria-label', 'sidebar.showContacts');
      return setAttribute(updatedTag, 'aria-label', translations.en['sidebar.showContacts']);
    },
    `${fileLabel} sidebar toggle`
  );

  html = updateSingleOpeningTag(
    html,
    (openTag) => hasClass(openTag, 'sidebar-info_more'),
    (openTag) => setAttribute(openTag, 'id', 'sidebar-contact-details'),
    `${fileLabel} sidebar contact details`
  );

  if (!findOpeningTags(html, (openTag) => getAttribute(openTag, 'id') === 'content-start').length) {
    const navigations = findElements(
      html,
      (openTag, tagName) => tagName.toLowerCase() === 'nav' && hasClass(openTag, 'navbar')
    );
    const navigation = navigations[0];
    const indent = lineIndentAt(html, navigation.openStart);
    const target = `${eol}${eol}${indent}<span class="content-start" id="content-start" tabindex="-1"></span>`;
    html = html.slice(0, navigation.closeEnd) + target + html.slice(navigation.closeEnd);
  }

  return html;
}

function syncSafeBlankLinks(html) {
  const openings = findOpeningTags(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'a' && getAttribute(openTag, 'target')?.toLowerCase() === '_blank'
  );
  let output = html;

  for (let index = openings.length - 1; index >= 0; index -= 1) {
    const opening = openings[index];
    const updatedTag = setAttribute(opening.openTag, 'rel', 'noopener noreferrer');
    output = output.slice(0, opening.openStart) + updatedTag + output.slice(opening.openEnd);
  }

  return output;
}

function syncPreferenceSwitches(html, fileLabel) {
  const eol = html.match(/\r\n|\n/)?.[0] || '\n';
  for (const kind of ['lang', 'theme']) {
    const attribute = `data-${kind}-btn`;
    const matches = findElements(html, (tag, name) => name.toLowerCase() === 'button' && hasAttribute(tag, attribute));
    if (matches.length !== 1) throw new Error(`${fileLabel}: expected one ${attribute} button.`);
    const [{ openStart, closeEnd }] = matches;
    const button = renderPreferenceSwitch(kind, translations.en, lineIndentAt(html, openStart), eol);
    html = html.slice(0, openStart) + button + html.slice(closeEnd);
  }
  return html;
}

function syncAssetVersions(html) {
  const versionedAssets = {
    'assets/js/preferences.js': '20261118-1',
    'assets/css/style.css': '20261118-1',
    'assets/css/field-notes.css': '20261118-2',
    'assets/css/custom_project_preview.css': '20261006-1',
    'assets/css/featured-robots.css': '20261118-3',
    'assets/js/robot-previews.js': '20261109-1',
    'assets/js/site-data.js': '20261118-3',
    'assets/css/cu-brick-exploded.css': '20261118-3',
    'assets/js/cu-brick-exploded.js': '20261118-3',
    'assets/css/tapper-exploded.css': '20261109-1',
    'assets/js/tapper-exploded.js': '20261118-2',
    'assets/js/i18n.js': '20261118-1',
    'assets/js/filters.js': '20261028-1',
    'assets/js/theme.js': '20261118-1',
    'assets/js/app-init.js': '20261118-1',
    'assets/js/contact-form.js': '20261023-1',
    'assets/js/project-preview.js': '20261006-1',
    'assets/js/ui-interactions.js': '20261028-1',
    'assets/js/navigation.js': '20261028-1'
  };

  return Object.entries(versionedAssets).reduce((output, [assetPath, version]) => {
    const escapedPath = assetPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`((?:href|src)=["'][^"']*${escapedPath})(?:\\?[^"'\\s>]*)?`, 'g');
    return output.replace(pattern, `$1?v=${version}`);
  }, html);
}

function syncResponsiveLayoutSizes(html, fileLabel) {
  const leadSizes = '(min-width: 1600px) 620px, (min-width: 1180px) calc((100vw - 470px) * 0.61), (min-width: 960px) 55vw, 92vw';
  const pairedSizes = '(min-width: 1600px) 302px, (min-width: 1180px) calc((100vw - 496px) * 0.305), (min-width: 960px) calc(27.5vw - 8px), (min-width: 621px) 44vw, 92vw';
  const railSizes = '(min-width: 1600px) 310px, (min-width: 1380px) calc((100vw - 470px) * 0.275), (min-width: 1180px) 310px, (min-width: 760px) 310px, (min-width: 560px) 45vw, 78vw';
  const modelSizes = '(min-width: 1600px) 540px, (min-width: 1180px) calc((100vw - 480px) / 2), (min-width: 760px) 44vw, 92vw';
  const mediaContainers = findElements(html, (openTag) =>
    hasClass(openTag, 'project-lead-media')
    || hasClass(openTag, 'photo-sequence__stage')
    || hasClass(openTag, 'project-preview-img-box')
    || hasClass(openTag, 'robot-preview__visual'));

  let output = html;
  for (const container of mediaContainers.reverse()) {
    const inner = output.slice(container.openEnd, container.closeStart);
    const sizes = hasClass(container.openTag, 'project-preview-img-box')
      ? railSizes : hasClass(container.openTag, 'robot-preview__visual') ? modelSizes
        : /class=["'][^"']*\bproject-media-grid\b/.test(inner) ? pairedSizes : leadSizes;
    const updated = inner.replace(/<img\b[^>]*>/gi, (tag) =>
      setAttribute(tag, hasAttribute(tag, 'data-src') ? 'data-sizes' : 'sizes', sizes));
    output = output.slice(0, container.openEnd) + updated + output.slice(container.closeStart);
  }
  return output;
}

function renderTranslation(value) {
  return /<\/?[A-Za-z][^>]*>/.test(value) ? value : escapeHtml(value);
}

function validateCanonicalData() {
  const projectFiles = projectPages.map(({ file }) => file);
  if (new Set(projectFiles).size !== projectFiles.length) {
    throw new Error('siteProjects contains duplicate project files.');
  }

  for (const project of projectPages) {
    if (!project.file || !project.title?.en || !project.title?.zhHant) {
      throw new Error(`siteProjects.${project.key} is missing a file or localized title.`);
    }

    const requiredSeoFields = [
      'description', 'ogDescription', 'twitterDescription', 'image',
      'structuredDescription', 'keywords', 'lastmod'
    ];
    const missingSeoFields = requiredSeoFields.filter((field) => !project.seo?.[field]);
    if (missingSeoFields.length) {
      throw new Error(`siteProjects.${project.key}.seo is missing ${missingSeoFields.join(', ')}.`);
    }

    for (const language of ['en', 'zhHant']) {
      const copy = project.copy?.[language];
      if (!copy?.content || copy.title !== project.title[language]) {
        throw new Error(`Project copy mismatch for ${project.key}.${language}.`);
      }
    }
  }
}

function validateIndexTranslationStructure(html, fileLabel) {
  const actualCounts = {};
  findOpeningTags(html, (openTag) => getAttribute(openTag, 'data-i18n') !== null)
    .forEach(({ openTag }) => {
      const key = getAttribute(openTag, 'data-i18n');
      actualCounts[key] = (actualCounts[key] || 0) + 1;
    });

  for (const [key, expectedCount] of Object.entries(requiredIndexTranslationCounts)) {
    const actualCount = actualCounts[key] || 0;
    if (actualCount !== expectedCount) {
      throw new Error(`${fileLabel}: expected ${expectedCount} data-i18n="${key}" element(s), found ${actualCount}.`);
    }
  }

  const requiredAttributeCounts = {
    'data-i18n-placeholder': {
      'contact.emailAddress': 1,
      'contact.fullName': 1,
      'contact.message': 1
    },
    'data-i18n-aria-label': {
      'nav.primary': 1,
      'nav.menu': 1,
      'nav.preferences': 1,
      'sidebar.showContacts': 1,
      'language.traditionalChinese': 1,
      'theme.lightMode': 1
    }
  };

  for (const [attributeName, requiredCounts] of Object.entries(requiredAttributeCounts)) {
    const attributeCounts = {};
    findOpeningTags(html, (openTag) => getAttribute(openTag, attributeName) !== null)
      .forEach(({ openTag }) => {
        const key = getAttribute(openTag, attributeName);
        attributeCounts[key] = (attributeCounts[key] || 0) + 1;
      });
    for (const [key, expectedCount] of Object.entries(requiredCounts)) {
      if ((attributeCounts[key] || 0) !== expectedCount) {
        throw new Error(`${fileLabel}: expected ${expectedCount} ${attributeName}="${key}" element(s).`);
      }
    }
  }
}

function validateSecondaryPageStructure(html, fileLabel, pageType) {
  const requiredKeys = [
    'accessibility.skipToContent',
    'nav.about', 'nav.resume', 'nav.projects',
    'nav.publications', 'nav.blog', 'nav.contact', 'nav.menu'
  ];

  if (pageType === 'project') {
    requiredKeys.push('projects.back', 'project.overview');
  } else if (pageType === 'blog') {
    requiredKeys.push('blog.backToBlog');
  }

  const keyCounts = {};
  findOpeningTags(html, (openTag) => getAttribute(openTag, 'data-i18n') !== null)
    .forEach(({ openTag }) => {
      const key = getAttribute(openTag, 'data-i18n');
      keyCounts[key] = (keyCounts[key] || 0) + 1;
    });

  requiredKeys.forEach((key) => {
    if ((keyCounts[key] || 0) !== 1) {
      throw new Error(`${fileLabel}: expected one data-i18n="${key}" element.`);
    }
  });

  for (const key of ['nav.primary', 'nav.menu', 'nav.preferences', 'sidebar.showContacts', 'language.traditionalChinese', 'theme.lightMode']) {
    const count = findOpeningTags(
      html,
      (openTag) => getAttribute(openTag, 'data-i18n-aria-label') === key
    ).length;
    if (count !== 1) {
      throw new Error(`${fileLabel}: expected one data-i18n-aria-label="${key}" element.`);
    }
  }
}

function syncDataI18n(html, fileLabel) {
  const allElements = findElements(
    html,
    (openTag) => getAttribute(openTag, 'data-i18n') !== null
  );
  const elements = allElements.filter((element) => !allElements.some((parent) =>
    parent.openStart < element.openStart && parent.closeEnd > element.closeEnd
  ));
  let output = html;

  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    if (voidElements.has(element.tagName)) continue;

    const key = getAttribute(element.openTag, 'data-i18n');
    const value = translations.en[key];
    if (value === undefined) {
      throw new Error(`${fileLabel}: missing English translation for ${key}.`);
    }

    const renderedValue = key === 'projects.back'
      ? `&larr; ${renderTranslation(value)}`
      : renderTranslation(value);

    output = output.slice(0, element.openEnd)
      + renderedValue
      + output.slice(element.closeStart);
  }

  return output;
}

function syncTranslatedAttribute(html, fileLabel, dataAttribute, outputAttribute) {
  const openings = findOpeningTags(
    html,
    (openTag) => getAttribute(openTag, dataAttribute) !== null
  );
  let output = html;

  for (let index = openings.length - 1; index >= 0; index -= 1) {
    const opening = openings[index];
    const key = getAttribute(opening.openTag, dataAttribute);
    const value = translations.en[key];
    if (value === undefined) {
      throw new Error(`${fileLabel}: missing English translation for ${key}.`);
    }
    const updatedTag = setAttribute(opening.openTag, outputAttribute, value);
    output = output.slice(0, opening.openStart) + updatedTag + output.slice(opening.openEnd);
  }

  return output;
}

function syncLanguageAttributes(html, fileLabel) {
  const languageMap = { en: 'en', zhHant: 'zh-Hant' };
  const openings = findOpeningTags(html, (openTag) => getAttribute(openTag, 'data-lang') !== null);
  let output = html;

  for (let index = openings.length - 1; index >= 0; index -= 1) {
    const opening = openings[index];
    const dataLanguage = getAttribute(opening.openTag, 'data-lang');
    const language = languageMap[dataLanguage];
    if (!language) {
      throw new Error(`${fileLabel}: unsupported data-lang value ${dataLanguage}.`);
    }
    const updatedTag = setAttribute(opening.openTag, 'lang', language);
    output = output.slice(0, opening.openStart) + updatedTag + output.slice(opening.openEnd);
  }

  return output;
}

function syncCanonicalHomepageLinks(html) {
  const openings = findOpeningTags(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'a' && getAttribute(openTag, 'href') !== null
  );
  let output = html;

  for (let index = openings.length - 1; index >= 0; index -= 1) {
    const opening = openings[index];
    const href = getAttribute(opening.openTag, 'href');
    const match = href.match(/^(?:\/|\.\/|(?:\.\.\/)+)?index\.html([?#].*)?$/i);
    if (!match) continue;

    const canonicalHref = `/${match[1] || ''}`;
    const updatedTag = setAttribute(opening.openTag, 'href', canonicalHref);
    output = output.slice(0, opening.openStart) + updatedTag + output.slice(opening.openEnd);
  }

  return output;
}

function syncHomepageRouteIds(html, fileLabel) {
  html = updateSingleOpeningTag(
    html,
    (_, tagName) => tagName.toLowerCase() === 'main',
    (openTag) => setAttribute(openTag, 'id', 'about'),
    `${fileLabel} about route target`
  );
  for (const route of ['resume', 'portfolio', 'publications', 'blog', 'contact']) {
    html = updateSingleOpeningTag(
      html,
      (openTag, tagName) => tagName.toLowerCase() === 'article' && getAttribute(openTag, 'data-page') === route,
      (openTag) => setAttribute(openTag, 'id', route),
      `${fileLabel} ${route} route target`
    );
  }
  return html;
}

function syncSharedShell(html, fileLabel) {
  const contactIds = siteProfile.contacts.map(({ id }) => id);
  if (new Set(contactIds).size !== contactIds.length) {
    throw new Error('siteProfile.contacts contains duplicate IDs.');
  }

  html = replaceElements(
    html,
    (openTag, tagName) => {
      const src = getAttribute(openTag, 'data-media-source') || getAttribute(openTag, 'src') || '';
      return tagName.toLowerCase() === 'img' && /assets\/images\/profile\.jpg$/i.test(src);
    },
    1,
    ({ openTag }) => ({ openTag: setAttribute(openTag, 'alt', `${siteProfile.fullName}, known as ${siteProfile.name}`) }),
    `${fileLabel} profile image`
  );

  const profileNameTag = fileLabel === 'index.html' ? 'h1' : 'p';
  html = replaceElementsByClass(
    html,
    null,
    'name',
    1,
    ({ openTag }) => ({
      openTag: setAttribute(retagOpeningTag(openTag, profileNameTag), 'title', `${siteProfile.fullName} (${siteProfile.name})`),
      inner: `${escapeHtml(siteProfile.name)}<span class="full-name">${escapeHtml(siteProfile.fullName)}</span>`,
      closingTag: `</${profileNameTag}>`
    }),
    `${fileLabel} profile name`
  );

  html = replaceElementsByClass(
    html,
    'p',
    'title',
    1,
    () => ({ inner: escapeHtml(siteProfile.role.en) }),
    `${fileLabel} profile role`
  );

  const contactItems = findElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'li' && hasClass(openTag, 'contact-item')
  );
  if (contactItems.length !== siteProfile.contacts.length) {
    throw new Error(`${fileLabel}: expected ${siteProfile.contacts.length} contact items.`);
  }

  const itemIds = contactItems.map(({ openTag }) => getAttribute(openTag, 'data-contact-id'));
  if (itemIds.some((id) => !id) || new Set(itemIds).size !== itemIds.length) {
    throw new Error(`${fileLabel}: contact items require unique data-contact-id values.`);
  }
  const unexpectedIds = itemIds.filter((id) => !contactIds.includes(id));
  const missingIds = contactIds.filter((id) => !itemIds.includes(id));
  if (unexpectedIds.length || missingIds.length) {
    throw new Error(`${fileLabel}: contact IDs do not match siteProfile.contacts.`);
  }

  const contactLists = findElements(html, (openTag, tagName) => tagName.toLowerCase() === 'ul' && hasClass(openTag, 'contacts-list'));
  if (contactLists.length !== 1) throw new Error(`${fileLabel}: expected one contact list.`);
  const contactList = contactLists[0];
  const contactIndent = lineIndentAt(html, contactList.openStart);
  const eol = html.match(/\r\n|\n/)?.[0] || '\n';
  const contactMarkup = renderProfileContacts(siteProfile, translations.en, `${contactIndent}  `, eol);
  html = html.slice(0, contactList.openEnd) + `${eol}${contactMarkup}${eol}${contactIndent}` + html.slice(contactList.closeStart);

  html = replaceElements(html, (openTag) => hasAttribute(openTag, 'data-sidebar-btn'), 1, ({ openTag }) => ({
    openTag: setAttribute(openTag, 'type', 'button'),
    inner: `<span data-i18n="sidebar.contacts">${escapeHtml(translations.en['sidebar.contacts'])}</span><ion-icon name="chevron-down" aria-hidden="true"></ion-icon>`
  }), `${fileLabel} contact disclosure`);

  html = replaceElementsByClass(
    html,
    'p',
    'copyright',
    1,
    () => ({ inner: `&copy; ${siteProfile.copyrightYear} ${escapeHtml(siteProfile.fullName)} (${escapeHtml(siteProfile.name)})` }),
    `${fileLabel} copyright`
  );

  html = replaceElementsByClass(
    html,
    null,
    'back-to-top',
    1,
    () => ({ inner: escapeHtml(translations.en['footer.backToTop']) }),
    `${fileLabel} back-to-top link`
  );

  html = replaceOptionalMetaContent(html, fileLabel, 'name', 'author', siteProfile.fullName);

  return html;
}

function syncHeadingStructure(html, fileLabel) {
  if (fileLabel === 'index.html') return html;

  return replaceElementsByClass(
    html,
    null,
    'article-title',
    1,
    ({ openTag }) => ({
      openTag: retagOpeningTag(openTag, 'h1'),
      closingTag: '</h1>'
    }),
    `${fileLabel} primary content heading`
  );
}

function replaceMetaContent(html, fileLabel, attributeName, attributeValue, content) {
  const openings = findOpeningTags(
    html,
    (openTag, tagName) =>
      tagName.toLowerCase() === 'meta' && getAttribute(openTag, attributeName) === attributeValue
  );
  if (openings.length !== 1) {
    throw new Error(`${fileLabel}: expected one meta[${attributeName}="${attributeValue}"].`);
  }
  const opening = openings[0];
  const updatedTag = setAttribute(opening.openTag, 'content', content);
  return html.slice(0, opening.openStart) + updatedTag + html.slice(opening.openEnd);
}

function replaceOptionalMetaContent(html, fileLabel, attributeName, attributeValue, content) {
  const openings = findOpeningTags(
    html,
    (openTag, tagName) =>
      tagName.toLowerCase() === 'meta' && getAttribute(openTag, attributeName) === attributeValue
  );
  if (openings.length > 1) {
    throw new Error(`${fileLabel}: expected at most one meta[${attributeName}="${attributeValue}"].`);
  }
  if (!openings.length) return html;
  const opening = openings[0];
  const updatedTag = setAttribute(opening.openTag, 'content', content);
  return html.slice(0, opening.openStart) + updatedTag + html.slice(opening.openEnd);
}

function upsertMetaContent(html, fileLabel, attributeName, attributeValue, content, eol) {
  const openings = findOpeningTags(
    html,
    (openTag, tagName) =>
      tagName.toLowerCase() === 'meta' && getAttribute(openTag, attributeName) === attributeValue
  );
  if (openings.length > 1) {
    throw new Error(`${fileLabel}: expected at most one meta[${attributeName}="${attributeValue}"].`);
  }
  if (openings.length === 1) {
    const opening = openings[0];
    const updatedTag = setAttribute(opening.openTag, 'content', content);
    return html.slice(0, opening.openStart) + updatedTag + html.slice(opening.openEnd);
  }

  const headClose = html.search(/<\/head\s*>/i);
  if (headClose < 0) throw new Error(`${fileLabel}: missing closing head element.`);
  const headLineStart = html.lastIndexOf('\n', headClose - 1) + 1;
  const headIndent = html.slice(headLineStart, headClose).match(/^\s*/)[0];
  const indent = `${headIndent}  `;
  const tag = `<meta ${attributeName}="${escapeAttribute(attributeValue)}" content="${escapeAttribute(content)}" />`;
  return html.slice(0, headLineStart) + `${indent}${tag}${eol}` + html.slice(headLineStart);
}

function normalizeSingleLineMetaIndentation(html) {
  return html
    .replace(/^[ \t]*(<meta\b[^>\r\n]*\/?>)[ \t]*$/gmi, '    $1')
    .replace(/^[ \t]*<\/head>[ \t]*$/gmi, '  </head>');
}

function moveLateHeadMetadata(html, eol) {
  const headOpen = html.search(/<head\b[^>]*>/i);
  const headClose = html.search(/<\/head\s*>/i);
  if (headOpen < 0 || headClose < 0) return html;
  const firstScriptOrStyle = html.slice(headOpen, headClose).search(/<(?:script|style)\b/i);
  if (firstScriptOrStyle < 0) return html;
  const cutoff = headOpen + firstScriptOrStyle;
  const lateMeta = findOpeningTags(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'meta'
  ).filter((opening) => opening.openStart > cutoff && opening.openEnd < headClose)
    .map((opening) => {
      const lineStart = html.lastIndexOf('\n', opening.openStart - 1) + 1;
      const lineEndIndex = html.indexOf('\n', opening.openEnd);
      const lineEnd = lineEndIndex < 0 ? opening.openEnd : lineEndIndex + 1;
      const line = html.slice(lineStart, lineEnd).trim();
      return line === opening.openTag ? { ...opening, lineStart, lineEnd } : null;
    })
    .filter(Boolean);

  if (!lateMeta.length) return html;
  const tagsToMove = lateMeta.map(({ openTag }) => openTag.trim());
  let output = html;
  for (let index = lateMeta.length - 1; index >= 0; index -= 1) {
    const meta = lateMeta[index];
    output = output.slice(0, meta.lineStart) + output.slice(meta.lineEnd);
  }

  const updatedHeadOpen = output.search(/<head\b[^>]*>/i);
  const updatedHeadClose = output.search(/<\/head\s*>/i);
  const updatedCutoffOffset = output.slice(updatedHeadOpen, updatedHeadClose).search(/<(?:script|style)\b/i);
  const updatedCutoff = updatedHeadOpen + updatedCutoffOffset;
  const insertionStart = output.lastIndexOf('\n', updatedCutoff - 1) + 1;
  const block = tagsToMove.map(tag => `    ${tag}`).join(eol) + eol;
  return output.slice(0, insertionStart) + block + output.slice(insertionStart);
}

function mediaEntryFor(imagePath, fileLabel) {
  const manifestPath = String(imagePath).replace(/^\/+/, '');
  const entry = mediaManifest[manifestPath];
  if (!entry) throw new Error(`${fileLabel}: social image is missing from the media manifest: ${manifestPath}`);
  return entry;
}

function syncIndexableSocialMetadata(html, fileLabel, options, eol) {
  const { imagePath, imageAlt, modifiedDate } = options;
  const media = mediaEntryFor(imagePath, fileLabel);

  html = upsertMetaContent(html, fileLabel, 'name', 'robots', 'index, follow, max-image-preview:large', eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:site_name', `${siteProfile.fullName} Portfolio`, eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:image:alt', imageAlt, eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:image:width', String(media.width), eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:image:height', String(media.height), eol);
  html = upsertMetaContent(html, fileLabel, 'name', 'twitter:image:alt', imageAlt, eol);
  if (modifiedDate) {
    html = upsertMetaContent(html, fileLabel, 'property', 'article:modified_time', modifiedDate, eol);
  }
  return html;
}

function replaceLinkHref(html, fileLabel, rel, href) {
  const openings = findOpeningTags(
    html,
    (openTag, tagName) =>
      tagName.toLowerCase() === 'link' && getAttribute(openTag, 'rel') === rel
  );
  if (openings.length !== 1) {
    throw new Error(`${fileLabel}: expected one link[rel="${rel}"].`);
  }
  const opening = openings[0];
  const updatedTag = setAttribute(opening.openTag, 'href', href);
  return html.slice(0, opening.openStart) + updatedTag + html.slice(opening.openEnd);
}

function absoluteSiteUrl(sitePath = '') {
  return new URL(sitePath, `${siteProfile.siteUrl}/`).toString();
}

function personSchemaReference() {
  return {
    '@type': 'Person',
    '@id': `${siteProfile.siteUrl}/#person`,
    name: siteProfile.fullName,
    alternateName: [siteProfile.name, siteProfile.publishedName],
    givenName: siteProfile.givenName,
    familyName: siteProfile.familyName,
    url: `${siteProfile.siteUrl}/`
  };
}

function replaceJsonLdByType(html, fileLabel, schemaType, updateData, eol) {
  const elements = findElements(
    html,
    (openTag, tagName) =>
      tagName.toLowerCase() === 'script' && getAttribute(openTag, 'type') === 'application/ld+json',
  );

  const candidates = elements.map((element) => {
    let data;
    try {
      data = JSON.parse(html.slice(element.openEnd, element.closeStart).trim());
    } catch (error) {
      throw new Error(`${fileLabel}: invalid JSON-LD (${error.message}).`);
    }
    return { element, data };
  }).filter(({ data }) => data['@type'] === schemaType);

  if (candidates.length !== 1) {
    throw new Error(`${fileLabel}: expected one ${schemaType} JSON-LD block, found ${candidates.length}.`);
  }

  const { element, data } = candidates[0];
  const updatedData = updateData(data) || data;
  const parentIndent = lineIndentAt(html, element.openStart);
  const updatedInner = formatBlock(JSON.stringify(updatedData, null, 2), parentIndent, eol);
  return html.slice(0, element.openEnd) + updatedInner + html.slice(element.closeStart);
}

function syncProjectJsonLd(html, fileLabel, project, eol) {
  return replaceJsonLdByType(html, fileLabel, 'CreativeWork', (data) => {
    const canonicalUrl = absoluteSiteUrl(project.file);
    data['@id'] = `${canonicalUrl}#creative-work`;
    data.headline = project.title.en;
    data.name = project.title.en;
    data.url = canonicalUrl;
    data.image = absoluteSiteUrl(project.seo.image);
    data.description = project.seo.structuredDescription;
    data.keywords = project.seo.keywords;
    data.dateModified = project.seo.lastmod;
    data.inLanguage = ['en', 'zh-Hant'];
    data.mainEntityOfPage = {
      '@type': 'WebPage',
      '@id': canonicalUrl
    };
    data.author = personSchemaReference();
    if (project.awards?.length) {
      data.award = project.awards.map(({ name }) => name);
      data.subjectOf = project.awards.map(({ name, url }) => ({
        '@type': 'BlogPosting',
        '@id': `${absoluteSiteUrl(url)}#blog-posting`,
        headline: name,
        url: absoluteSiteUrl(url)
      }));
    } else {
      delete data.award;
      delete data.subjectOf;
    }
    if (project.citations?.length) data.citation = project.citations;
    else delete data.citation;
    return data;
  }, eol);
}

function syncHomepageProjectLinks(html, fileLabel) {
  const projectLinks = findElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'a'
  ).map((element) => {
    const inner = html.slice(element.openEnd, element.closeStart);
    const previewMatch = inner.match(/data-i18n=["']projectPreview\.([^"']+)["']/);
    const cardMatch = inner.match(/data-i18n=["']project\.([^"']+)\.title["']/);
    return {
      element,
      key: previewMatch?.[1] || cardMatch?.[1] || null
    };
  }).filter(({ key }) => key);

  const actualCounts = {};
  projectLinks.forEach(({ key }) => {
    actualCounts[key] = (actualCounts[key] || 0) + 1;
  });

  for (const project of projectPages) {
    const expectedCount = 1 + Number(homepageWork.selected.includes(project.key)) + Number(homepageWork.current === project.key);
    if ((actualCounts[project.key] || 0) !== expectedCount) {
      throw new Error(`${fileLabel}: expected ${expectedCount} link(s) for project ${project.key}.`);
    }
  }

  let output = html;
  for (let index = projectLinks.length - 1; index >= 0; index -= 1) {
    const { element, key } = projectLinks[index];
    const project = siteProjects[key];
    if (!project) {
      throw new Error(`${fileLabel}: unknown project link key ${key}.`);
    }
    const updatedTag = setAttribute(element.openTag, 'href', project.file);
    output = output.slice(0, element.openStart) + updatedTag + output.slice(element.openEnd);
  }

  const featuredLinks = findElements(output, (openTag, tagName) =>
    tagName.toLowerCase() === 'a' && hasAttribute(openTag, 'data-featured-project'));
  for (const { key } of homepageWork.featured) {
    const views = featuredLinks.filter(({ openTag }) => getAttribute(openTag, 'data-featured-project') === key)
      .map(({ openTag }) => getAttribute(openTag, 'data-featured-view')).sort();
    if (views.join(',') !== 'explore,project') throw new Error(`${fileLabel}: missing featured actions for ${key}.`);
  }
  for (const element of featuredLinks.reverse()) {
    const key = getAttribute(element.openTag, 'data-featured-project');
    const featured = homepageWork.featured.find(project => project.key === key);
    if (!featured) throw new Error(`${fileLabel}: unknown featured project ${key}.`);
    const suffix = getAttribute(element.openTag, 'data-featured-view') === 'explore' ? `#${featured.anchor}` : '';
    const updatedTag = setAttribute(element.openTag, 'href', `${siteProjects[key].file}${suffix}`);
    output = output.slice(0, element.openStart) + updatedTag + output.slice(element.openEnd);
  }
  const featuredOrder = findElements(output, openTag => hasAttribute(openTag, 'data-robot-preview'))
    .map(({ openTag }) => getAttribute(openTag, 'data-robot-preview'));
  const selectedOrder = findElements(output, openTag => hasAttribute(openTag, 'data-selected-project'))
    .map(({ openTag }) => getAttribute(openTag, 'data-selected-project'));
  if (featuredOrder.join(',') !== homepageWork.featured.map(({ key }) => key).join(',')
    || selectedOrder.join(',') !== homepageWork.selected.join(',')) {
    throw new Error(`${fileLabel}: homepage project order does not match homepageWork.`);
  }
  return output;
}

function syncHomepageMetadata(html, fileLabel, eol) {
  const canonicalUrl = `${siteProfile.siteUrl}/`;
  const imageUrl = absoluteSiteUrl(siteProfile.seo.image);

  html = syncHomepageProjectLinks(html, fileLabel);
  html = syncHomepageRouteIds(html, fileLabel);

  html = replaceElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'title',
    1,
    () => ({ inner: escapeHtml(siteProfile.seo.title) }),
    `${fileLabel} document title`
  );
  html = replaceMetaContent(html, fileLabel, 'name', 'description', siteProfile.seo.description);
  html = replaceMetaContent(html, fileLabel, 'name', 'keywords', siteProfile.seo.keywords);
  html = replaceMetaContent(html, fileLabel, 'name', 'author', siteProfile.fullName);
  html = replaceLinkHref(html, fileLabel, 'canonical', canonicalUrl);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:title', siteProfile.seo.title);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:description', siteProfile.seo.ogDescription);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:image', imageUrl);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:url', canonicalUrl);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:site_name', `${siteProfile.fullName} Portfolio`);
  html = replaceMetaContent(html, fileLabel, 'name', 'twitter:title', siteProfile.seo.title);
  html = replaceMetaContent(html, fileLabel, 'name', 'twitter:description', siteProfile.seo.twitterDescription);
  html = replaceMetaContent(html, fileLabel, 'name', 'twitter:image', imageUrl);
  html = syncIndexableSocialMetadata(html, fileLabel, {
    imagePath: siteProfile.seo.image,
    imageAlt: siteProfile.seo.imageAlt
  }, eol);

  html = replaceJsonLdByType(html, fileLabel, 'ProfilePage', (data) => {
    data['@id'] = `${canonicalUrl}#profile-page`;
    data.name = siteProfile.seo.schemaName;
    data.url = canonicalUrl;
    data.description = siteProfile.seo.schemaDescription;
    data.dateModified = siteProfile.seo.schemaDateModified;
    data.inLanguage = ['en', 'zh-Hant'];
    data.mainEntity = {
      ...(data.mainEntity || {}),
      ...personSchemaReference(),
      jobTitle: siteProfile.role.en,
      image: imageUrl,
      identifier: {
        '@type': 'PropertyValue',
        propertyID: 'ORCID',
        value: siteProfile.contacts.find(({ id }) => id === 'orcid')?.value
      },
      address: {
        '@type': 'PostalAddress',
        addressLocality: siteProfile.location.en
      },
      sameAs: siteProfile.contacts
        .filter(({ id }) => ['github', 'linkedin', 'orcid'].includes(id))
        .map(({ href }) => href),
      knowsAbout: siteProfile.seo.knowsAbout
    };
    data.hasPart = [
      ...projectPages.map((project) => ({
        '@type': 'CreativeWork',
        '@id': `${absoluteSiteUrl(project.file)}#creative-work`,
        name: project.title.en,
        url: absoluteSiteUrl(project.file)
      })),
      ...Object.values(standalonePages).map((page) => ({
        '@type': 'WebApplication',
        '@id': `${absoluteSiteUrl(page.file)}#web-application`,
        name: page.seo.schemaName,
        url: absoluteSiteUrl(page.file)
      })),
      ...projectPages.flatMap((project) => (project.awards || []).map(({ name, url }) => ({
        '@type': 'BlogPosting',
        '@id': `${absoluteSiteUrl(url)}#blog-posting`,
        headline: name,
        url: absoluteSiteUrl(url)
      })))
    ];
    return data;
  }, eol);

  html = replaceJsonLdByType(html, fileLabel, 'WebSite', (data) => {
    data['@context'] = 'https://schema.org';
    data['@type'] = 'WebSite';
    data['@id'] = `${canonicalUrl}#website`;
    data.name = siteProfile.fullName;
    data.alternateName = [siteProfile.name, `${siteProfile.name} Portfolio`];
    data.url = canonicalUrl;
    data.publisher = { '@id': `${canonicalUrl}#person` };
    data.inLanguage = ['en', 'zh-Hant'];
    return data;
  }, eol);

  html = replaceJsonLdByType(html, fileLabel, 'ItemList', (data) => {
    data.name = `Robotics and Engineering Projects by ${siteProfile.fullName} (${siteProfile.name})`;
    const listedWorks = [
      ...projectPages.map((project) => ({
        type: 'CreativeWork',
        id: `${absoluteSiteUrl(project.file)}#creative-work`,
        url: absoluteSiteUrl(project.file),
        name: project.title.en,
        description: project.seo.structuredDescription
      })),
      ...Object.values(standalonePages).map((page) => ({
        type: 'WebApplication',
        id: `${absoluteSiteUrl(page.file)}#web-application`,
        url: absoluteSiteUrl(page.file),
        name: page.seo.schemaName,
        description: page.seo.schemaDescription
      }))
    ];
    data.itemListElement = listedWorks.map((work, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      url: work.url,
      name: work.name,
      description: work.description,
      item: {
        '@type': work.type,
        '@id': work.id,
        name: work.name,
        url: work.url
      }
    }));
    return data;
  }, eol);

  return html;
}

function syncDashboardMetadata(html, fileLabel, eol) {
  const page = standalonePages.dashboard;
  const canonicalUrl = absoluteSiteUrl(page.file);
  const imageUrl = absoluteSiteUrl(page.seo.image);

  html = replaceElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'title',
    1,
    () => ({ inner: escapeHtml(page.seo.title) }),
    `${fileLabel} document title`
  );
  html = replaceMetaContent(html, fileLabel, 'name', 'description', page.seo.description);
  html = upsertMetaContent(html, fileLabel, 'name', 'author', siteProfile.fullName, eol);
  html = replaceLinkHref(html, fileLabel, 'canonical', canonicalUrl);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:title', page.seo.title, eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:description', page.seo.ogDescription, eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:image', imageUrl, eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:url', canonicalUrl, eol);
  html = upsertMetaContent(html, fileLabel, 'property', 'og:type', 'website', eol);
  html = upsertMetaContent(html, fileLabel, 'name', 'twitter:card', 'summary_large_image', eol);
  html = upsertMetaContent(html, fileLabel, 'name', 'twitter:title', page.seo.title, eol);
  html = upsertMetaContent(html, fileLabel, 'name', 'twitter:description', page.seo.twitterDescription, eol);
  html = upsertMetaContent(html, fileLabel, 'name', 'twitter:image', imageUrl, eol);
  html = syncIndexableSocialMetadata(html, fileLabel, {
    imagePath: page.seo.image,
    imageAlt: page.seo.imageAlt
  }, eol);

  html = replaceJsonLdByType(html, fileLabel, 'WebApplication', (data) => {
    data['@id'] = `${canonicalUrl}#web-application`;
    data.name = page.seo.schemaName;
    data.url = canonicalUrl;
    data.description = page.seo.schemaDescription;
    data.image = imageUrl;
    data.applicationCategory = 'UtilitiesApplication';
    data.operatingSystem = 'Any';
    data.isAccessibleForFree = true;
    data.dateModified = page.seo.lastmod;
    data.inLanguage = ['en', 'zh-Hant'];
    data.author = personSchemaReference();
    return data;
  }, eol);

  return html;
}

function syncProjectLead(html, leadMedia, fileLabel, eol) {
  const normalizeEmptyLines = (markup) => markup.replace(/^[ \t]+(?=\r?$)/gm, '');
  const elementsWithClass = (className) => findElements(html, (openTag) => hasClass(openTag, className));
  const intros = elementsWithClass('project-intro');
  const galleries = elementsWithClass('project-photo-showcase');
  const leads = elementsWithClass('project-lead');
  if (intros.length !== 1 || galleries.length > 1 || leads.length > 1) {
    throw new Error(`${fileLabel}: expected one project intro and at most one gallery and lead.`);
  }
  if (Boolean(galleries.length) === Boolean(leadMedia)) {
    throw new Error(`${fileLabel}: project lead requires either an existing gallery or one canonical media block.`);
  }

  const elementMarkup = (element) => dedent(
    lineIndentAt(html, element.openStart) + html.slice(element.openStart, element.closeEnd)
  );
  const introMarkup = elementMarkup(intros[0]);
  const mediaMarkup = galleries.length
    ? elementMarkup(galleries[0])
    : `<div class="project-lead-media">${formatBlock(
      leadMedia.replace(/<img\b[^>]*>/gi, (tag) => setAttribute(tag, 'loading', 'eager')),
      '',
      '\n',
      'Generated from assets/js/site-data.js by generate-site-content.js.'
    )}</div>`;
  const contents = `${introMarkup}\n\n${mediaMarkup}`;

  if (leads.length) {
    const lead = leads[0];
    if (intros[0].openStart < lead.openEnd || intros[0].closeEnd > lead.closeStart
      || galleries.some((gallery) => gallery.openStart < lead.openEnd || gallery.closeEnd > lead.closeStart)) {
      throw new Error(`${fileLabel}: intro and gallery must remain inside project-lead.`);
    }
    const indent = lineIndentAt(html, lead.openStart);
    return normalizeEmptyLines(replaceElementsByClass(html, 'div', 'project-lead', 1,
      () => ({ inner: formatBlock(contents, indent, eol) }), `${fileLabel} project lead`));
  }

  const intro = intros[0];
  const indent = lineIndentAt(html, intro.openStart);
  const replacement = `<div class="project-lead">${formatBlock(contents, indent, eol)}</div>`;
  const changes = [
    { start: intro.openStart, end: intro.closeEnd, replacement },
    ...galleries.map((gallery) => ({ start: gallery.openStart, end: gallery.closeEnd, replacement: '' }))
  ].sort((left, right) => right.start - left.start);
  return normalizeEmptyLines(changes.reduce((output, change) =>
    output.slice(0, change.start) + change.replacement + output.slice(change.end), html));
}

function syncProjectPage(html, project, fileLabel, eol) {
  const copy = project.copy?.en;
  if (!copy) {
    throw new Error(`${fileLabel}: missing English project content for ${project.key}.`);
  }
  if (copy.title !== project.title.en) {
    throw new Error(`${fileLabel}: project translation title does not match siteProjects.${project.key}.`);
  }
  const { overview, leadMedia, details } = splitProjectContent(copy.content);

  html = replaceElementsByClass(
    html,
    'article',
    'portfolio',
    1,
    ({ openTag }) => ({
      openTag: setAttribute(openTag, 'data-project-key', project.key)
    }),
    `${fileLabel} project article`
  );

  html = replaceElementsByClass(
    html,
    null,
    'article-title',
    1,
    () => ({ inner: escapeHtml(project.title.en) }),
    `${fileLabel} project title`
  );

  const introElements = findElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'div' && hasClass(openTag, 'project-intro-copy')
  );
  if (introElements.length !== 1) {
    throw new Error(`${fileLabel}: expected one project-intro-copy element.`);
  }
  const introIndent = lineIndentAt(html, introElements[0].openStart);
  html = replaceElementsByClass(
    html,
    'div',
    'project-intro-copy',
    1,
    () => ({ inner: formatBlock(overview, introIndent, eol) }),
    `${fileLabel} project overview`
  );

  html = replaceElementsByClass(
    html,
    'p',
    'project-intro__eyebrow',
    1,
    () => ({ inner: escapeHtml((project.detailEyebrow || project.previewTitle)?.en || '') }),
    `${fileLabel} project preview`
  );

  const contentElements = findElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'div' && hasClass(openTag, 'project-content')
  );
  if (contentElements.length !== 1) {
    throw new Error(`${fileLabel}: expected one project-content element.`);
  }
  const parentIndent = lineIndentAt(html, contentElements[0].openStart);
  html = replaceElementsByClass(
    html,
    'div',
    'project-content',
    1,
    () => ({
      inner: formatBlock(
        details,
        parentIndent,
        eol,
        'Generated from assets/js/site-data.js by generate-site-content.js.'
      )
    }),
    `${fileLabel} project content`
  );

  html = syncProjectLead(html, leadMedia, fileLabel, eol);

  const documentTitle = `${project.title.en} | ${siteProfile.fullName}`;
  const canonicalUrl = absoluteSiteUrl(project.file);
  const imageUrl = absoluteSiteUrl(project.seo.image);
  html = replaceElements(
    html,
    (openTag, tagName) => tagName.toLowerCase() === 'title',
    1,
    () => ({ inner: escapeHtml(documentTitle) }),
    `${fileLabel} document title`
  );
  html = replaceMetaContent(html, fileLabel, 'name', 'description', project.seo.description);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:title', documentTitle);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:description', project.seo.ogDescription);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:image', imageUrl);
  html = replaceMetaContent(html, fileLabel, 'property', 'og:url', canonicalUrl);
  html = replaceMetaContent(html, fileLabel, 'name', 'twitter:title', documentTitle);
  html = replaceMetaContent(html, fileLabel, 'name', 'twitter:description', project.seo.twitterDescription);
  html = replaceMetaContent(html, fileLabel, 'name', 'twitter:image', imageUrl);
  html = replaceLinkHref(html, fileLabel, 'canonical', canonicalUrl);
  html = upsertMetaContent(html, fileLabel, 'name', 'author', siteProfile.fullName, eol);
  html = syncIndexableSocialMetadata(html, fileLabel, {
    imagePath: project.seo.image,
    imageAlt: `${project.title.en} project`,
    modifiedDate: project.seo.lastmod
  }, eol);
  html = syncProjectJsonLd(html, fileLabel, project, eol);

  return html;
}

function updateFile(relativePath, transform) {
  const absolutePath = path.join(rootDir, relativePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`${relativePath}: file does not exist.`);
  }

  const original = fs.readFileSync(absolutePath, 'utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const updated = transform(original, eol);

  if (updated !== original) {
    changedFiles.push(relativePath.replace(/\\/g, '/'));
    pendingWrites.push({ absolutePath, updated });
  }
}

function getSharedPagePaths() {
  const blogDir = path.join(rootDir, 'blog');
  const blogPages = fs.existsSync(blogDir)
    ? fs.readdirSync(blogDir)
      .filter((file) => file.toLowerCase().endsWith('.html'))
      .sort()
      .map((file) => path.join('blog', file))
    : [];

  return [
    'index.html',
    ...projectPages.map((project) => project.file),
    ...blogPages
  ];
}

function getGeneratedGitPaths() {
  return [
    'assets/data/posts.json',
    'assets/data/media-manifest.json',
    'assets/images/optimized',
    'sitemap.xml',
    'blog',
    'index.html',
    'blog-post.html',
    ...Object.values(standalonePages).map((page) => page.file),
    ...projectPages.map((project) => project.file)
  ];
}

const projectByFile = new Map(projectPages.map((project) => [project.file, project]));

if (listMode) {
  getGeneratedGitPaths().forEach((file) => console.log(file));
} else {
  validateCanonicalData();

  for (const relativePath of getSharedPagePaths()) {
    updateFile(relativePath, (html, eol) => {
      let output = ensureAccessibleShell(html, relativePath, eol);
      output = syncSharedShell(output, relativePath);
      output = syncPreferenceSwitches(output, relativePath);

      if (relativePath === 'index.html') {
        validateIndexTranslationStructure(output, relativePath);
      } else {
        validateSecondaryPageStructure(
          output,
          relativePath,
          projectByFile.has(relativePath) ? 'project' : 'blog'
        );
      }

      output = syncDataI18n(output, relativePath);
      output = syncTranslatedAttribute(output, relativePath, 'data-i18n-placeholder', 'placeholder');
      output = syncTranslatedAttribute(output, relativePath, 'data-i18n-aria-label', 'aria-label');
      output = syncCanonicalHomepageLinks(output);
      output = syncHeadingStructure(output, relativePath);

      if (relativePath === 'index.html') {
        output = syncHomepageMetadata(output, relativePath, eol);
      }

      const project = projectByFile.get(relativePath);
      if (project) {
        output = syncProjectPage(output, project, relativePath, eol);
      }

      output = syncLanguageAttributes(output, relativePath);
      output = syncAssetVersions(output);
      output = syncSafeBlankLinks(output);
      output = moveLateHeadMetadata(output, eol);
      output = normalizeSingleLineMetaIndentation(output);
      return syncResponsiveLayoutSizes(optimizeMediaMarkup(output, relativePath), relativePath);
    });
  }

  for (const page of Object.values(standalonePages)) {
    updateFile(page.file, (html, eol) => {
      let output = syncDashboardMetadata(html, page.file, eol);
      output = syncPreferenceSwitches(output, page.file);
      output = syncAssetVersions(output);
      output = syncCanonicalHomepageLinks(output);
      output = syncSafeBlankLinks(output);
      output = moveLateHeadMetadata(output, eol);
      return normalizeSingleLineMetaIndentation(output);
    });
  }

  for (const file of ['404.html', 'blog-post.html']) {
    updateFile(file, (html) => syncAssetVersions(html));
  }

  if (!checkMode) {
    commitFileTransaction(pendingWrites.map(({ absolutePath, updated }) => ({
      targetPath: absolutePath,
      content: updated
    })));
  }

  if (checkMode && changedFiles.length) {
    console.error('Generated site content is out of date:');
    changedFiles.forEach((file) => console.error(`- ${file}`));
    process.exitCode = 1;
  } else if (changedFiles.length) {
    console.log(`Updated ${changedFiles.length} generated site content file(s):`);
    changedFiles.forEach((file) => console.log(`- ${file}`));
  } else {
    console.log('Generated site content is already up to date.');
  }
}
