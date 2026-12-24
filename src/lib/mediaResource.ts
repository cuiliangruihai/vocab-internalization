export async function localMediaResource(value: string): Promise<{ url: string; release: () => void }> {
  if (!window.vocabMobile || !value.startsWith("/api/")) return { url: value, release: () => {} };
  const response = await fetch(value);
  if (!response.ok) throw new Error("本机音视频资料暂不可用");
  const url = URL.createObjectURL(await response.blob());
  return { url, release: () => URL.revokeObjectURL(url) };
}
