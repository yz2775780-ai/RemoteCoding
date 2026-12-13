// Decode on-device only. Camera and image import share the same bounded canvas.
const canvas = document.createElement("canvas");
const context = canvas.getContext("2d", { willReadFrequently: true });
let generation = 0;
let stream;
let timer;

function decode(image, width, height) {
  if (!width || !height) return;
  const scale = Math.min(1, 1400 / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const frame = context.getImageData(0, 0, canvas.width, canvas.height);
  context.clearRect(0, 0, canvas.width, canvas.height);
  return window.jsQR(frame.data, frame.width, frame.height)?.data;
}

export async function decodeFile(file) {
  const image = await createImageBitmap(file);
  try {
    return decode(image, image.width, image.height);
  } finally {
    image.close();
  }
}

export function stopCamera(video) {
  generation++;
  clearTimeout(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
}

export async function scan(video, onCode, onError) {
  stopCamera(video);
  const current = generation;
  try {
    const camera = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
    });
    if (current !== generation) {
      camera.getTracks().forEach(track => track.stop());
      return;
    }
    stream = camera;
    video.srcObject = stream;
    await video.play();
    function read() {
      if (current !== generation) return;
      try {
        const code = decode(video, video.videoWidth, video.videoHeight);
        if (code) onCode(code);
        else timer = setTimeout(read, 220);
      } catch {
        stopCamera(video);
        onError();
      }
    }
    read();
  } catch {
    if (current === generation) onError();
  }
}
