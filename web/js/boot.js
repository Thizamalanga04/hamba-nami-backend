/* Runs before the page is first drawn (a plain script in <head>, not a module). It marks the page when the first-run
   intro is due (js/app/intro.js), so a new rider sees the yellow intro straight away and a returning rider never sees
   it flash. When the phone's storage cannot be read (some private modes), there is no intro: the app works as a guest.
   The phone's status bar turns yellow with the intro (the same yellow as --intro-yellow in account.css); the app's own
   colour is kept on the tag, and intro.js puts it back when the intro is done. */
(function () {
  try {
    if (localStorage.getItem('hn-intro')) return;
    document.documentElement.classList.add('intro');
    const theme = document.querySelector('meta[name="theme-color"]');
    if (theme) {
      theme.setAttribute('data-app-color', theme.getAttribute('content') || '');
      theme.setAttribute('content', '#ffce00');
    }
  } catch (e) {
    /* storage blocked */
  }
})();
