const modal = document.getElementById('modal');
const media = document.getElementById('media');
const caption = document.getElementById('title');
const closeBtn = document.getElementById('close');

export const isOpen = () => !modal.hidden;

/* Shows an artwork (image, video, or a model's preview image) in the modal. */
export function show(item) {
  media.replaceChildren();
  const src = item.preview || item.src;
  if (src) {
    const isVideo = item.type === 'video' || /\.(mp4|webm)$/i.test(src);
    const el = isVideo
      ? Object.assign(document.createElement('video'), { src, controls: true, autoplay: true, loop: true, playsInline: true })
      : Object.assign(document.createElement('img'), { src, alt: item.title ?? '' });
    media.append(el);
  }
  caption.textContent = item.title ?? '';
  modal.hidden = false;
}

export function close() {
  media.querySelectorAll('video').forEach((v) => v.pause());
  media.replaceChildren();
  modal.hidden = true;
}

closeBtn.addEventListener('click', close);
modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });
