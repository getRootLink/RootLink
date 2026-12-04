/* Curated public genealogy institutions. No contact records or network calls. */
(function (root) {
  'use strict';

  const DIRECTORY = [
    {
      id: 'quanzhou_archives', name: '泉州市档案馆', scope: '泉州地区',
      aliases: ['泉州', '南安', 'Quanzhou', "Nan'an", 'Nanan'], specificity: 2,
      entry_url: 'https://www.quanzhou.gov.cn/zfb/xxgk/zfxxgkzl/ztzl/qzda/dazw/202101/t20210108_2495210.htm',
      source_url: 'https://www.quanzhou.gov.cn/zfb/xxgk/zfxxgkzl/ztzl/qzda/dazw/202101/t20210108_2495210.htm',
      service: '档案局报道记录了馆内一批南安族谱的修复；该页是馆藏线索，不是预约入口。请向档案馆核对具体族谱能否查阅。',
      service_en: 'An archive report records restoration of Nan’an genealogies. This page is a collection lead, not an appointment portal; ask the archive whether a specific genealogy can be consulted.'
    },
    {
      id: 'jiangmen_archives', name: '江门市档案馆', scope: '江门五邑地区',
      aliases: ['江门', '江門', '五邑', '新会', '新會', '台山', '臺山', '开平', '開平', '恩平', '鹤山', '鶴山', 'Jiangmen', 'Wuyi', 'Xinhui', 'Taishan', 'Hoi Ping', 'Toisan'], specificity: 2,
      entry_url: 'https://www.jiangmen.gov.cn/home/bmdt/content/post_3016107.html',
      source_url: 'https://www.jiangmen.gov.cn/home/bmdt/content/post_3016107.html',
      service: '江门市政府介绍了档案馆牵头的「侨都根源」小程序和家谱查询。链接为政府网站刊载的使用介绍，具体馆藏和可用性以小程序及档案馆为准。',
      service_en: 'The Jiangmen government describes a genealogy search through the archive-led Qiaodu Genyuan mini program. The link is a government introduction; confirm holdings and availability with the mini program and archive.'
    },
    {
      id: 'fujian_library', name: '福建省图书馆', scope: '福建省',
      aliases: ['福建', '泉州', '南安', '福州', '厦门', '廈門', 'Fujian', 'Quanzhou', "Nan'an", 'Nanan', 'Fuzhou', 'Xiamen'], specificity: 1,
      entry_url: 'https://www.fjlib.net/zt/fjlswxzhhfwpt/',
      source_url: 'https://www.fjlib.net/zt/fjlswxzhhfwpt/',
      service: '在福建历史文献平台查「福建家族谱」和「福建地方志」；页面有图书馆的机构咨询入口。',
      service_en: 'Search the Fujian historical documents platform for Fujian genealogies and local gazetteers; the page includes the library’s institutional enquiry entry.'
    },
    {
      id: 'shanghai_library', name: '上海图书馆家谱馆', scope: '上海馆藏及跨地区家谱查阅',
      aliases: ['上海', 'Shanghai'], specificity: 1,
      entry_url: 'https://www.library.sh.cn/special/GenealogyLibrary/',
      source_url: 'https://www.library.sh.cn/article/93272',
      service: '从家谱馆的馆藏检索和阅览服务起步；先核对有无对应版本及预约规则。',
      service_en: 'Start with the genealogy library’s catalogue and reading services; first check whether the relevant edition exists and what reservation rules apply.'
    },
    {
      id: 'national_library', name: '国家图书馆古籍馆·家谱旧方志阅览室', scope: '全国馆藏查询起点', aliases: [], specificity: 0,
      entry_url: 'https://app.nlc.cn/dzzn/ggg.html', source_url: 'https://app.nlc.cn/dzzn/ggg.html',
      service: '服务页面说明家谱和旧方志馆藏、专业咨询及阅览要求；可先询问是否有相应地区和姓氏的资料。',
      service_en: 'The service page describes genealogy and local gazetteer holdings, specialist enquiries, and reading requirements; ask whether materials for the relevant region and surname are available.'
    }
  ];

  const ENGLISH = /^[\x00-\x7F]*$/;
  function clean(value) {
    return value.normalize('NFKC').replace(/[’]/g, "'").toLocaleLowerCase().trim().split(/\s+/).join(' ');
  }
  function matches(region, alias) {
    const candidate = clean(alias);
    if (ENGLISH.test(candidate)) {
      return new RegExp('(?<![a-z0-9])' + candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])', 'i').test(region);
    }
    return region.includes(candidate);
  }
  function result(item, matchType) {
    return {
      id: item.id, name: item.name, scope: item.scope, entry_url: item.entry_url,
      source_url: item.source_url, service: item.service, match_type: matchType,
      source_checked_on: '2026-12-04'
    };
  }
  function match(location) {
    const region = typeof location === 'string' && location.length <= 120 ? clean(location) : '';
    const found = DIRECTORY.filter(item => item.aliases.some(alias => matches(region, alias)))
      .sort((a, b) => b.specificity - a.specificity);
    const regional = found.slice(0, 3).map(item => result(item, 'regional'));
    const status = regional.length ? 'regional_match' : 'national_fallback';
    const institutions = regional.length ? regional : [result(DIRECTORY[DIRECTORY.length - 1], 'national_fallback')];
    return {
      institutions_json: JSON.stringify({ status, institutions }),
      regional_match_count: status === 'regional_match' ? institutions.length : 0,
      status,
      institutions
    };
  }
  function label(lang, zh, en) { return lang === 'en' ? en : zh; }
  function appendText(document, parent, tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }
  function render(location, lang, container) {
    if (!container || !container.ownerDocument && typeof document === 'undefined') return null;
    const doc = container.ownerDocument || document;
    const currentLang = lang === 'en' ? 'en' : 'zh';
    const data = match(location);
    while (container.firstChild) container.removeChild(container.firstChild);
    appendText(doc, container, 'h2', label(currentLang, '公开机构线索', 'Public institution leads'), 'root-link-institutions-title');
    appendText(doc, container, 'p', data.status === 'regional_match'
      ? label(currentLang, '按你填写的祖籍/省市县提供地方线索（覆盖地区不代表已找到你的家谱，也不代表机构一定能办理）。', 'Based on the ancestral place you entered, these are local leads. Coverage does not mean your genealogy was found or that the institution can handle the request.' )
      : label(currentLang, '暂未识别到具体地区，以下是全国查询起点；如能补充县市，结果可能更具体。', 'No specific region was recognized. Start with this nationwide enquiry point; adding a county or city may make the results more specific.'), 'root-link-institutions-note');
    const list = doc.createElement('ul');
    list.className = 'root-link-institutions-list';
    container.appendChild(list);
    data.institutions.forEach(item => {
      const card = doc.createElement('li');
      card.className = 'root-link-institution';
      appendText(doc, card, 'h3', item.name);
      appendText(doc, card, 'p', item.scope);
      appendText(doc, card, 'p', currentLang === 'en' ? DIRECTORY.find(entry => entry.id === item.id).service_en : item.service);
      const entry = doc.createElement('a');
      entry.textContent = label(currentLang, '官方入口', 'Official entry');
      entry.href = item.entry_url; entry.target = '_blank'; entry.rel = 'noopener noreferrer';
      card.appendChild(entry);
      const source = doc.createElement('a');
      source.textContent = label(currentLang, '来源', 'Source');
      source.href = item.source_url; source.target = '_blank'; source.rel = 'noopener noreferrer';
      card.appendChild(source);
      list.appendChild(card);
    });
    return data;
  }
  root.rootLinkInstitutions = { match, render };
})(typeof window === 'object' ? window : globalThis);
