/** Foreground controls for the live interactions in one selected conversation. */
import { LengthMetrics } from '@kit.ArkUI'

interface Choice { label: string; description?: string }
interface Question { id: string; question: string; header?: string; detail?: string; multiSelect?: boolean; options?: Choice[] }
interface Interaction { id: string; kind: string; questions?: Question[]; toolName?: string; reason?: string; argumentsJson?: string }
interface Snapshot { enabled: boolean; items: Interaction[] }
interface Result { outcome: string }
interface Answer { id: string; selected: string[]; custom?: string }
interface Decision { kind: string; id: string; answers?: Answer[]; outcome?: string }
interface WireRequest { method: string; sessionId: string; decision?: Decision }

@Component
export struct InteractionPanel {
  @StorageLink('productInForeground') @Watch('foregroundChanged') private productInForeground: boolean = true
  @Prop @Watch('selectionChanged') sessionId: string = ''
  @Prop @Watch('selectionChanged') connectionGeneration: number = 0
  send: (raw: string) => Promise<string> = (_raw: string) => Promise.reject(new Error('interaction unavailable'))
  @State private items: Interaction[] = []
  @State private draft: Answer[] = []
  @State private saving: boolean = false
  @State private notice: string = ''
  private generation: number = 0
  private active: boolean = false
  private refreshSequence: number = 0
  private timer: number = -1

  aboutToAppear(): void { this.active = true; this.selectionChanged() }
  aboutToDisappear(): void { this.active = false; this.retire() }

  private retire(): void {
    this.generation++
    clearTimeout(this.timer)
    this.timer = -1
    this.items = []
    this.draft = []
    this.saving = false
    this.notice = ''
  }

  private foregroundChanged(): void {
    this.refreshSequence++
    clearTimeout(this.timer)
    if (this.active && this.productInForeground && !this.saving && this.sessionId.length > 0) void this.refresh(this.generation)
  }

  private selectionChanged(): void {
    this.retire()
    if (this.active && this.productInForeground && this.sessionId.length > 0) void this.refresh(this.generation)
  }

  private async refresh(generation: number): Promise<void> {
    if (!this.productInForeground) return
    const sequence = ++this.refreshSequence
    try {
      if (this.saving) return
      const query: WireRequest = { method: 'interactions', sessionId: this.sessionId }
      const result = JSON.parse(await this.send(JSON.stringify(query))) as Snapshot
      if (sequence !== this.refreshSequence || generation !== this.generation || this.saving) return
      const next = result.enabled ? result.items : []
      if (this.items[0]?.id !== next[0]?.id) this.draft = []
      if (JSON.stringify(this.items) !== JSON.stringify(next)) this.items = next
      if (!result.enabled) this.notice = 'unauthorized'
      else if (this.notice === 'unavailable' || this.notice === 'unauthorized') this.notice = ''
      else if (this.notice === 'unknown') this.notice = next.length > 0 ? 'pending' : 'unknown-settled'
    } catch (error) {
      void error
      if (sequence === this.refreshSequence && generation === this.generation && !this.saving) this.notice = 'unavailable'
    } finally {
      if (sequence === this.refreshSequence && this.active && generation === this.generation) this.timer = setTimeout(() => { void this.refresh(generation) }, 1500)
    }
  }

  private chosen(id: string): Answer | undefined { return this.draft.find((answer: Answer) => answer.id === id) }

  private update(answer: Answer): void {
    this.draft = [...this.draft.filter((entry: Answer) => entry.id !== answer.id), answer]
  }

  private choose(question: Question, label: string): void {
    const current = this.chosen(question.id)
    const selected = current?.selected ?? []
    const next = selected.includes(label) ? selected.filter((choice: string) => choice !== label)
      : question.multiSelect === true ? [...selected, label] : [label]
    this.update({ id: question.id, selected: next, custom: question.multiSelect === true ? current?.custom : undefined })
  }

  private custom(question: Question, text: string): void {
    const selected = question.multiSelect === true || text.length === 0 ? this.chosen(question.id)?.selected ?? [] : []
    this.update({ id: question.id, selected, custom: text.length > 0 ? text : undefined })
  }

  private answer(item: Interaction): void {
    const answers = (item.questions ?? []).map((question: Question): Answer => {
      const entry = this.chosen(question.id)
      const custom = entry?.custom?.trim()
      if (custom !== undefined && custom.length > 0) return { id: question.id, selected: entry?.selected ?? [], custom }
      return { id: question.id, selected: entry?.selected ?? [] }
    })
    void this.submit({ kind: 'question', id: item.id, answers })
  }

  private async submit(decision: Decision): Promise<void> {
    if (!this.active || !this.canDecide() || this.items[0]?.id !== decision.id) return
    const generation = this.generation
    this.saving = true
    this.notice = ''
    try {
      const request: WireRequest = { method: 'interaction-decide', sessionId: this.sessionId, decision }
      const result = JSON.parse(await this.send(JSON.stringify(request))) as Result
      if (generation !== this.generation) return
      this.notice = result.outcome
      if (result.outcome !== 'invalid') {
        this.items = this.items.filter((item: Interaction) => item.id !== decision.id)
        this.draft = []
      }
    } catch (error) {
      void error
      if (generation === this.generation) this.notice = 'unknown'
    } finally {
      if (generation === this.generation) {
        this.saving = false
        clearTimeout(this.timer)
        void this.refresh(generation)
      }
    }
  }

  private canDecide(): boolean { return !this.saving && this.notice !== 'unavailable' && this.notice !== 'unauthorized' && this.notice !== 'unknown' }
  private noticeLabel(): Resource {
    switch (this.notice) {
      case 'accepted': return $r('app.string.interaction_sent')
      case 'stale': return $r('app.string.interaction_stale')
      case 'denied': return $r('app.string.interaction_denied')
      case 'invalid': return $r('app.string.interaction_invalid')
      case 'unavailable': return $r('app.string.interaction_unavailable')
      case 'unauthorized': return $r('app.string.interaction_unauthorized')
      case 'pending': return $r('app.string.interaction_pending')
      case 'unknown-settled': return $r('app.string.interaction_stale')
      default: return $r('app.string.interaction_unknown')
    }
  }

  @Builder private questionFields(question: Question) {
    Column({ space: 8 }) {
      if (question.header !== undefined) { Text(question.header).fontSize(13).fontColor($r('app.color.text_secondary')).width('100%') }
      Text(question.question).fontSize(15).fontColor($r('app.color.text_primary')).width('100%')
      if (question.detail !== undefined) { Text(question.detail).fontSize(14).fontColor($r('app.color.text_secondary')).width('100%') }
      ForEach(question.options ?? [], (choice: Choice) => {
        Row({ space: 8 }) {
          Checkbox({ name: choice.label }).select(this.chosen(question.id)?.selected.includes(choice.label) === true)
            .accessibilityText(choice.label).enabled(this.canDecide()).onChange(() => this.choose(question, choice.label))
          Column({ space: 3 }) {
            Text(choice.label).fontSize(14).fontColor($r('app.color.text_primary')).width('100%')
            if (choice.description !== undefined) { Text(choice.description).fontSize(13).fontColor($r('app.color.text_secondary')).width('100%') }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ minHeight: 44 })
      }, (choice: Choice) => choice.label)
      TextArea({ text: this.chosen(question.id)?.custom ?? '', placeholder: $r('app.string.interaction_custom') })
        .width('100%').constraintSize({ minHeight: 44, maxHeight: 140 }).maxLength(8192).fontSize(14)
        .backgroundColor($r('app.color.surface_high')).fontColor($r('app.color.text_primary')).borderRadius(12)
        .enabled(this.canDecide()).onChange((value: string) => this.custom(question, value))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder private actions(item: Interaction) {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
      if (item.kind === 'approval') {
        Button($r('app.string.interaction_reject')).id('product-interaction-reject').constraintSize({ minHeight: 44 })
          .backgroundColor($r('app.color.surface_high')).fontColor($r('app.color.text_primary')).enabled(this.canDecide())
          .onClick(() => { void this.submit({ kind: 'approval', id: item.id, outcome: 'rejected' }) })
        Button($r('app.string.interaction_allow_once')).id('product-interaction-approve').constraintSize({ minHeight: 44 })
          .backgroundColor($r('app.color.accent')).fontColor($r('app.color.text_on_accent')).enabled(this.canDecide() && item.argumentsJson !== undefined)
          .onClick(() => { void this.submit({ kind: 'approval', id: item.id, outcome: 'allowed-once' }) })
      } else {
        Button($r('app.string.interaction_answer')).id('product-interaction-answer').constraintSize({ minHeight: 44 })
          .backgroundColor($r('app.color.accent')).fontColor($r('app.color.text_on_accent')).enabled(this.canDecide()).onClick(() => this.answer(item))
      }
    }.width('100%')
  }

  @Builder private card(item: Interaction) {
    Column({ space: 12 }) {
      Text(item.kind === 'approval' ? $r('app.string.interaction_approval') : $r('app.string.interaction_questions'))
        .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).width('100%')
      if (item.kind === 'approval') {
        Text(item.toolName ?? '').fontSize(14).fontColor($r('app.color.text_primary')).width('100%')
        if (item.reason !== undefined) { Text(item.reason).fontSize(14).fontColor($r('app.color.text_secondary')).width('100%') }
        if (item.argumentsJson !== undefined) {
          Text(item.argumentsJson).fontSize(14).fontColor($r('app.color.text_primary')).copyOption(CopyOptions.LocalDevice).width('100%')
        } else {
          Text($r('app.string.interaction_arguments_unavailable')).fontSize(14).fontColor($r('app.color.text_secondary')).width('100%')
        }
      } else {
        ForEach(item.questions ?? [], (question: Question) => { this.questionFields(question) }, (question: Question) => question.id)
      }
      this.actions(item)
    }.id('product-interaction-card').width('100%').padding(14).backgroundColor($r('app.color.surface')).borderRadius(16).alignItems(HorizontalAlign.Start)
  }

  build() {
    if (this.items.length > 0 || this.notice.length > 0) {
      Column({ space: 8 }) {
        if (this.items.length > 0) {
          ForEach(this.items.slice(0, 1), (item: Interaction) => { this.card(item) }, (item: Interaction) => item.id)
        }
        if (this.saving || this.notice.length > 0) {
          Text(this.saving ? $r('app.string.interaction_sending') : this.noticeLabel()).id('product-interaction-status')
            .fontSize(13).lineHeight(19).fontColor($r('app.color.text_secondary')).width('100%')
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }
}
