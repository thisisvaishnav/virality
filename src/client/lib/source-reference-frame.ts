import { BlobSource, CanvasSink, Input, MP4, QTFF, WEBM } from "mediabunny";

export async function readSourceReferenceFrame(file: File): Promise<Blob> {
  const input = new Input({ formats: [MP4, QTFF, WEBM], source: new BlobSource(file) });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("No video track.");
    const timestamp = await video.getFirstTimestamp();
    const frame = await new CanvasSink(video, {
      width: Math.min(960, await video.getDisplayWidth())
    }).getCanvas(timestamp);
    if (!frame) throw new Error("No reference frame.");
    if (frame.canvas instanceof HTMLCanvasElement) {
      const canvas = frame.canvas;
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Could not create a reference frame.")), "image/jpeg", 0.88);
      });
    }
    return await frame.canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 });
  } finally {
    input.dispose();
  }
}
