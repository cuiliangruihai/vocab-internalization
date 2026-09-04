export async function playAudioUrl(url: string) {
  const audio = new Audio(url);
  await audio.play();
}

export function speakText(text: string): Promise<void> {
  if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
    return Promise.reject(new Error("当前浏览器不支持系统发音"));
  }

  return new Promise((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 0.86;
    utterance.onend = () => resolve();
    utterance.onerror = () => reject(new Error("系统发音播放失败，请检查浏览器音频权限"));
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  });
}
