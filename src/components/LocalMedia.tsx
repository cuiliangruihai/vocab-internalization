import { forwardRef, useEffect, useState, type ComponentPropsWithoutRef } from "react";
import { localMediaResource } from "../lib/mediaResource";

function useMediaResource(source?: string) {
  const local = Boolean(window.vocabMobile && source?.startsWith("/api/"));
  const [resolved, setResolved] = useState<{ source: string; url: string } | null>(null);
  useEffect(() => {
    if (!source || !local) return;
    let active = true;
    let release: (() => void) | undefined;
    void localMediaResource(source).then(resource => {
      if (!active) { resource.release(); return; }
      release = resource.release;
      setResolved({ source, url: resource.url });
    }).catch(() => { if (active) setResolved(null); });
    return () => { active = false; release?.(); };
  }, [source, local]);
  return local ? resolved && resolved.source === source ? resolved.url : undefined : source;
}

export const LocalAudio = forwardRef<HTMLAudioElement, ComponentPropsWithoutRef<"audio">>((props, ref) => (
  <audio {...props} ref={ref} src={useMediaResource(props.src)} />
));

export const LocalVideo = forwardRef<HTMLVideoElement, ComponentPropsWithoutRef<"video">>((props, ref) => (
  <video {...props} ref={ref} src={useMediaResource(props.src)} />
));
