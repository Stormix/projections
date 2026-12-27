// The kit's boundary around a renderer's presentation: a failure is contained and reported, never a blank frame.
import {Component, type ErrorInfo, type ReactNode} from 'react'
import {useKitMessages} from './messages.js'

interface BoundaryProps {
  children: ReactNode
  /** Clears a caught failure when it changes, for example when the host sends a new document. */
  resetKey: unknown
  onError?: ((message: string) => void) | undefined
}

/** A caught presentation failure: its message between the kit's words for a failure (`failure.presentation`). */
function BoundaryFailure({message}: {message: string}) {
  const messages = useKitMessages()
  return (
    <div className="error-state" role="alert">
      <h3>{messages['failure.presentation']}</h3>
      <p>{message}</p>
      <p>{messages['failure.presentation-fallback']}</p>
    </div>
  )
}

/** Contains a presentation failure and reports it; the host's table and text views stay available. */
export class RendererBoundary extends Component<BoundaryProps, {error: string | null; resetKey: unknown}> {
  /** The caught failure's message, or `null` while the children render; the `resetKey` it was caught under. */
  override state = {error: null as string | null, resetKey: this.props.resetKey}
  /** Keeps a thrown error's message (or its string form, for a non-`Error`) to show in place of the children. */
  static getDerivedStateFromError(error: unknown) {
    return {error: error instanceof Error ? error.message : String(error)}
  }
  /** Clears a caught failure when `resetKey` changes, so the children render again. */
  static getDerivedStateFromProps(props: BoundaryProps, state: {error: string | null; resetKey: unknown}) {
    return props.resetKey === state.resetKey ? null : {error: null, resetKey: props.resetKey}
  }
  /** Reports the failure's message through `onError`, if given. */
  override componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError?.(error.message || String(error))
  }
  /** The children, or after a failure an alert with its message that points to the host's table and text views. */
  override render() {
    return this.state.error ? <BoundaryFailure message={this.state.error} /> : this.props.children
  }
}
