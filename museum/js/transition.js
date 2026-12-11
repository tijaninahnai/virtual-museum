const overlay = document.getElementById('fade');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Fades the screen to black. Resolves once it is fully dark. */
export async function fadeOut() {
  overlay.classList.add('on');
  await wait(450);
}

/* Fades the screen back in. Resolves once it is fully visible. */
export async function fadeIn() {
  overlay.classList.remove('on');
  await wait(450);
}
