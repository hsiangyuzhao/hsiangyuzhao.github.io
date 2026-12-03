(() => {
  const revealItems = document.querySelectorAll('[data-reveal]');
  const navLinks = [...document.querySelectorAll('.nav-links a')];
  const sections = navLinks.map((link) => document.querySelector(link.hash));
  const footer = document.querySelector('.site-footer');

  const year = document.querySelector('[data-year]');
  if (year) year.textContent = String(new Date().getFullYear());

  if (!('IntersectionObserver' in window)) {
    revealItems.forEach((item) => item.classList.add('is-visible'));
    return;
  }

  const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      revealObserver.unobserve(entry.target);
    });
  }, { threshold: 0 });
  revealItems.forEach((item) => revealObserver.observe(item));

  // A section is current while it crosses a thin band in the upper third of
  // the viewport. The last section may be too short to reach that band, so it
  // becomes current once the footer is fully in view (end of page).
  const sectionsInBand = new Set();
  let atPageEnd = false;

  const updateActiveLink = () => {
    const current = atPageEnd
      ? sections[sections.length - 1]
      : sections.find((section) => sectionsInBand.has(section));
    navLinks.forEach((link, index) => {
      link.classList.toggle('is-active', sections[index] === current);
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
