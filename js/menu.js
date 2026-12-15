(function () {
  const btn = document.getElementById("menu-btn");
  const menu = document.getElementById("menu");
  if (!btn || !menu) return;
  const close = () => {
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    btn.setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !menu.contains(e.target)) close();
  });
  menu.querySelectorAll("a").forEach((a) => a.addEventListener("click", close));

  const legendToggle = document.getElementById("legend-toggle");
  const legendBody = document.getElementById("legend-body");
  if (legendToggle && legendBody) {
    legendToggle.addEventListener("click", () => {
      legendBody.hidden = !legendBody.hidden;
      legendToggle.setAttribute("aria-expanded", String(!legendBody.hidden));
    });
  }
})();
