"use client"
import { useState } from "react"
import { Check, ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
const examples = [
  [
    "available-movie",
    "Downloaded movie",
    "Open Plex to watch the existing file. The 13 GB shown is the size on the drive. Watching it adds nothing to your quota.",
  ],
  [
    "available-show",
    "Downloaded show",
    "The four seasons are already available. Check episode counts and sizes without sending another request.",
  ],
  [
    "missing-season",
    "Missing season",
    "Season 1 is available, so only season 2 can be selected. The estimate covers those eight episodes.",
  ],
  [
    "different-season",
    "Different members",
    "One member has requested season 1. Another can reserve 5.3 GB for season 2 using the same Sonarr profile. Only their season counts toward their limit.",
  ],
  [
    "same-season",
    "Same season at once",
    "Two people chose season 1. The first request reserved 7 GB. The second member kept all 20 GB free and can choose season 2. Overlapping requests are never partially submitted.",
  ],
]
export function RequestExamples() {
  const [selected, setSelected] = useState(0)
  const [file, title, description] = examples[selected]
  return (
    <div className="examples-content">
      <div className="example-choice">
        <div className="example-options" role="group" aria-label="Choose a request example">
          {examples.map(([name, label], i) => (
            <button key={name} aria-pressed={selected === i} onClick={() => setSelected(i)}>
              {label}
              {selected === i && <Check size={17} />}
            </button>
          ))}
        </div>
        <div aria-live="polite">
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <div className="example-jump">
          <Button
            variant="secondary"
            disabled={!selected}
            aria-label="Previous example"
            onClick={() => setSelected(selected - 1)}
          >
            <ChevronLeft />
          </Button>
          <span>
            {selected + 1} of {examples.length}
          </span>
          <Button
            variant="secondary"
            disabled={selected === examples.length - 1}
            aria-label="Next example"
            onClick={() => setSelected(selected + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <a href={"/examples/" + file + ".png"} aria-label={"Open full-size example of " + title.toLowerCase()}>
        <img
          key={file}
          width={390}
          height={844}
          src={"/examples/" + file + ".png"}
          alt={title + " in the mobile web app"}
        />
      </a>
    </div>
  )
}
