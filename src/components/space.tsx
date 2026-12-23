"use client"
import { useState } from "react"
import { HardDrive, Plus } from "lucide-react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { ErrorLine, Modal } from "./common"
import { GB, commitment, unassigned, describeSize, type Person, type State } from "@/lib/model"
import { errorText, type Mutate } from "@/lib/client"

export function MoreSpace({ me, mutate }: { me: Person; mutate: Mutate }) {
  const [open, setOpen] = useState(false)
  const [total, setTotal] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const request = me.space
  const minimum = Math.max(me.quota / GB + 1, Math.ceil((me.used + me.reserved) / GB))
  async function send(data: object) {
    if (busy) return
    setError("")
    setBusy(true)
    try {
      await mutate("space", data)
      setOpen(false)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  if (me.role !== "user") return null
  if (request) {
    const pending = request.status === "pending"
    return (
      <div className="space-update" role="status">
        <div className="between">
          <div>
            <strong>
              {pending
                ? "Storage request sent"
                : request.status === "granted"
                  ? "Limit increased"
                  : "Storage request declined"}
            </strong>
            <p>
              {pending
                ? "You asked for " +
                  describeSize(request.quota) +
                  " total. Your current limit applies until approval."
                : request.reply || "Your limit is " + describeSize(me.quota) + "."}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => send({ decision: pending ? "withdraw" : "dismiss", id: request.id })}
          >
            {pending ? "Withdraw" : "Dismiss"}
          </Button>
        </div>
        <ErrorLine text={error} />
      </div>
    )
  }
  return (
    <>
      <button
        className="tip"
        onClick={() => {
          setTotal(String(Math.min(5_000_000, Math.max(minimum, me.quota / GB + 10))))
          setError("")
          setMessage("")
          setOpen(true)
        }}
      >
        <Plus size={17} />
        Ask for more storage
      </button>
      {open && (
        <Modal
          title="Ask for more storage"
          subtitle={
            "You have " +
            describeSize(me.quota) +
            ". Choose your new total limit. Your admin will review it before anything changes."
          }
          onClose={() => {
            if (!busy) setOpen(false)
          }}
        >
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault()
              void send({ decision: "ask", quota: Number(total), message: message || undefined })
            }}
          >
            <label className="field">
              New total limit (GB)
              <Input
                type="number"
                required
                inputMode="numeric"
                step={1}
                min={minimum}
                max={5_000_000}
                value={total}
                onChange={(e) => setTotal(e.target.value)}
              />
              <small>
                {Number(total) >= minimum
                  ? describeSize(Number(total) * GB - me.quota) + " extra"
                  : "Enter at least " + minimum + " GB."}
              </small>
            </label>
            <label className="field">
              Message (optional)
              <Input
                maxLength={200}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="I’d like room for another season."
              />
            </label>
            <ErrorLine text={error} />
            <div className="actions">
              <Button type="button" disabled={busy} variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button disabled={busy || Number(total) < minimum}>{busy ? "Sending…" : "Send request"}</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}

export function SpaceReview({ state, mutate }: { state: State; mutate: Mutate }) {
  const [choice, setChoice] = useState<{ user: Person; grant: boolean }>()
  const [reply, setReply] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const waiting = state.users?.filter((u) => u.space?.status === "pending") || []
  const server = state.server
  if (!server || !waiting.length) return null
  const available = unassigned(server)
  function review(user: Person, grant: boolean) {
    setChoice({ user, grant })
    setError("")
    setReply("")
  }
  const request = choice?.user.space
  return (
    <section className="space-review group-section">
      <h2>
        <HardDrive size={19} />
        Storage requests
      </h2>
      {waiting.map((user) => {
        const req = user.space!
        const increase = req.quota - user.quota
        const extra = Math.max(0, req.quota - commitment(user))
        const shortage = extra > 0 && extra > available
        return (
          <div key={req.id} className="setting-line">
            <div>
              <strong>{user.name}</strong>
              <p>
                {describeSize(user.quota)} → {describeSize(req.quota)} total · {describeSize(increase)} extra
              </p>
              {req.message && <p>“{req.message}”</p>}
              {shortage && (
                <p className="short">
                  Assign another {describeSize(extra - available, true)} to the pool to approve.
                </p>
              )}
            </div>
            <div className="actions">
              <Button size="sm" variant="outline" onClick={() => review(user, false)}>
                Decline
              </Button>
              <Button size="sm" disabled={shortage} onClick={() => review(user, true)}>
                Grant space
              </Button>
            </div>
          </div>
        )
      })}
      {choice && request && (
        <Modal
          title={choice.grant ? "Increase storage?" : "Decline storage request?"}
          onClose={() => {
            if (!busy) setChoice(undefined)
          }}
          subtitle={
            choice.grant
              ? choice.user.name +
                " will have " +
                describeSize(request.quota) +
                " total. " +
                describeSize(Math.max(0, available - Math.max(0, request.quota - commitment(choice.user)))) +
                " will remain unassigned."
              : choice.user.name + " will keep their current limit."
          }
        >
          {!choice.grant && (
            <label className="field">
              Reason (optional)
              <Input maxLength={200} value={reply} onChange={(e) => setReply(e.target.value)} />
            </label>
          )}
          <ErrorLine text={error} />
          <div className="actions">
            <Button variant="secondary" disabled={busy} onClick={() => setChoice(undefined)}>
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                setError("")
                try {
                  await mutate(
                    "space",
                    {
                      id: request.id,
                      decision: choice.grant ? "grant" : "decline",
                      reply: reply || undefined,
                    },
                    choice.grant ? "Storage increased" : "Request declined",
                  )
                  setChoice(undefined)
                } catch (e) {
                  setError(errorText(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              {choice.grant ? "Grant space" : "Decline request"}
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
