import type { PracticeMode } from "../types";

function ReadingGraphic() {
  return <>
    <path d="M64 23C49 13 32 12 16 19V70C33 64 49 67 64 77C79 67 95 64 112 70V19C96 12 79 13 64 23Z" fill="currentColor" fillOpacity=".06" />
    <path d="M64 23V77M27 29L50 33M27 39L50 43M27 49L43 52M77 33L100 29M77 43L100 39M77 53L93 50" />
    <path d="M89 16V35L95 30L101 33V16" fill="currentColor" stroke="none" />
  </>;
}

function ListeningGraphic() {
  return <>
    <path d="M24 51V42C24 20 40 10 64 10S104 20 104 42V51" strokeWidth="4" />
    <rect x="16" y="41" width="17" height="31" rx="5" fill="currentColor" stroke="none" />
    <rect x="95" y="41" width="17" height="31" rx="5" fill="currentColor" stroke="none" />
    <path d="M44 45V59M54 36V68M64 28V76M74 36V68M84 45V59" strokeWidth="3" />
  </>;
}

function SpellingGraphic() {
  return <>
    <rect x="13" y="25" width="102" height="52" rx="4" fill="currentColor" fillOpacity=".05" />
    {[24, 42, 60, 78, 96].map(x => <rect key={x} x={x} y="36" width="10" height="10" rx="1" />)}
    {[24, 42, 60, 78, 96].map(x => <rect key={x} x={x} y="53" width="10" height="10" rx="1" fill={x === 60 ? "currentColor" : "none"} />)}
    <path d="M45 69H83M64 8V17M59 8H69M59 17H69" />
  </>;
}

function SpeakingGraphic() {
  return <>
    <rect x="53" y="9" width="22" height="43" rx="11" fill="currentColor" stroke="none" />
    <path d="M42 40V44C42 58 51 65 64 65S86 58 86 44V40M64 65V79M49 79H79" strokeWidth="3" />
    <path d="M31 24C27 31 27 39 31 46M21 18C14 28 14 42 21 52M97 24C101 31 101 39 97 46M107 18C114 28 114 42 107 52" strokeOpacity=".4" />
  </>;
}

function UsageGraphic() {
  return <>
    <path d="M17 15H91V54H43L26 68V54H17Z" fill="currentColor" fillOpacity=".06" />
    <path d="M36 29H73M36 39H61M101 34H112V73H98L83 83V73H59V65" />
    <path d="M83 37L91 45L109 22" strokeWidth="4" />
  </>;
}

export function PracticeModeGraphic({ mode }: { mode: PracticeMode | "course" }) {
  return <svg className="studio-mode-graphic" viewBox="0 0 128 88" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {mode === "reading" && <ReadingGraphic />}
    {mode === "listening" && <ListeningGraphic />}
    {mode === "spelling" && <SpellingGraphic />}
    {mode === "speaking" && <SpeakingGraphic />}
    {mode === "usage" && <UsageGraphic />}
    {mode === "course" && <>
      <rect x="31" y="12" width="70" height="54" rx="5" fill="currentColor" fillOpacity=".05" />
      <path d="M24 22H20V77H90V73M17 32H12V83H80M44 28H86M44 39H76M44 50H65M78 52L83 57L92 45" />
    </>}
    {mode === "mixed" && <>
      <g transform="translate(5 1) scale(.46)"><ReadingGraphic /></g>
      <g transform="translate(66 0) scale(.46)"><ListeningGraphic /></g>
      <g transform="translate(5 45) scale(.46)"><SpellingGraphic /></g>
      <g transform="translate(66 46) scale(.46)"><SpeakingGraphic /></g>
    </>}
  </svg>;
}
