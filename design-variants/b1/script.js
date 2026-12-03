(() => {
  const year = document.querySelector('[data-year]');
  year.textContent = String(new Date().getFullYear());

  const indexLinks = [...document.querySelectorAll('.section-index a')];
  const sections = indexLinks.map((link) => document.querySelector(link.hash));
  const footer = document.querySelector('.site-footer');

  // A section is current while it crosses a thin band in the upper third of
  // the viewport. The last section may be too short to reach that band, so it
  // becomes current once the footer is fully in view (end of page).
  const sectionsInBand = new Set();
  let atPageEnd = false;

  const updateActiveLink = () => {
    const current = atPageEnd
      ? sections[sections.length - 1]
      : sections.find((section) => sectionsInBand.has(section));
    indexLinks.forEach((link, index) => {
      const isCurrent = sections[index] === current;
      link.classList.toggle('is-active', isCurrent);
      if (isCurrent) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  };

  const sectionObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) sectionsInBand.add(entry.target);
      else sectionsInBand.delete(entry.target);
    });
    updateActiveLink();
  }, { rootMargin: '-30% 0px -65% 0px' });
  sections.forEach((section) => sectionObserver.observe(section));

  new IntersectionObserver(([entry]) => {
    atPageEnd = entry.intersectionRatio >= 0.98;
    updateActiveLink();
  }, { threshold: 0.98 }).observe(footer);
})();
