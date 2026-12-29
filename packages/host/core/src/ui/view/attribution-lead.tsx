import type {ReactNode} from 'react'
import {TriangleAlert} from 'lucide-react'
import {Alert, AlertDescription} from '../components/alert.js'
import {cn} from '../lib/utils.js'
import {Notices} from './notices.js'
import {useHostMessages} from '../messages.js'

/**
 * What a comparison's view leads with when what produced its extractions differs besides the code
 * (`viewAttributionLead`): a band like the notices' (`className`), before them, with a caution sign and in the text
 * colour rather than the notices' muted one, since it qualifies every change the view shows. `action` follows its
 * words, such as a button that dismisses it, which `descriptionId` (the words' element ID) can describe.
 */
export function AttributionLead({
  lead,
  className,
  action,
  descriptionId,
}: {
  lead: string | undefined
  className?: string
  action?: ReactNode
  descriptionId?: string
}) {
  const words = useHostMessages()
  if (!lead) return null
  return (
    <Alert role="note" aria-label={words['notices.attribution']} className={cn('ph-attribution', className)}>
      <TriangleAlert className="pj:h-4 pj:w-4" />
      <AlertDescription id={descriptionId} className="pj:text-foreground">
        <Notices notices={[lead]} />
      </AlertDescription>
      {action}
    </Alert>
  )
}
