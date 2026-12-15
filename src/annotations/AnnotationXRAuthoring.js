const TITLE_MAX_LENGTH = 120;
const NOTES_MAX_LENGTH = 4000;

const idleState = () => ({ mode: 'idle' });

/**
 * Transport-free XR authoring state machine. It only invokes annotation
 * runtime commands; controller gestures and Three.js presentation stay in the
 * XR layer, while BelowVR remains an adapter behind those same commands.
 */
export class AnnotationXRAuthoring {
  constructor(system, onChange = null) {
    this.system = system;
    this.onChange = onChange;
    this.state = idleState();
  }

  get enabled() {
    return this.system?.readOnly === false;
  }

  setState(state) {
    this.state = state || idleState();
    this.onChange?.(this.state);
    return this.state;
  }

  /** Follow an optimistic annotation id to the id the server assigned. */
  rekey(oldId, newId) {
    const state = this.state;
    if (!state || oldId === newId) return false;
    const hit = state.annotationId === oldId || state.hoverId === oldId;
    if (!hit) return false;
    this.setState({
      ...state,
      ...(state.annotationId === oldId ? { annotationId: newId } : {}),
      ...(state.hoverId === oldId ? { hoverId: newId } : {})
    });
    return true;
  }

  beginCreate(position) {
    if (!this.enabled || !position) return false;
    this.cancel();
    this.system.select?.([]);
    this.system.beginXRCreateDraft?.(position);
    this.setState({
      mode: 'create',
      position: { ...position },
      title: '',
      notes: '',
      field: 'title',
      shift: true
    });
    return true;
  }

  beginEdit(annotationId) {
    if (!this.enabled) return false;
    const annotation = this.system?.annotations?.get(annotationId);
    if (!annotation || this.system.remoteEditorOf?.(annotationId)) return false;
    this.cancel();
    this.system.select?.([annotationId]);
    this.system.beginXREditDraft?.(annotationId, annotation.title, annotation.notes || '');
    this.setState({
      mode: 'edit',
      annotationId,
      title: String(annotation.title || ''),
      notes: String(annotation.notes || ''),
      field: 'title',
      shift: false
    });
    return true;
  }

  beginMove(annotationId) {
    if (!this.enabled) return false;
    const annotation = this.system?.annotations?.get(annotationId);
    if (!annotation) return false;
    this.cancel();
    this.system.select?.([annotationId]);
    this.setState({
      mode: 'move',
      annotationId,
      originalPosition: { ...annotation.position },
      previewPosition: null
    });
    return true;
  }

  previewMove(position) {
    if (this.state.mode !== 'move' || !position) return false;
    this.state.previewPosition = { ...position };
    this.system.previewXRMove?.(this.state.annotationId, this.state.previewPosition);
    this.onChange?.(this.state);
    return true;
  }

  commitMove(position = this.state.previewPosition) {
    if (this.state.mode !== 'move' || !position) return false;
    const { annotationId } = this.state;
    const result = this.system.move?.(annotationId, position);
    if (!result) return false;
    this.setState(idleState());
    return true;
  }

  beginMeasure(annotationId) {
    if (!this.enabled || !this.system?.annotations?.has(annotationId)) return false;
    this.cancel();
    this.system.select?.([annotationId]);
    this.setState({ mode: 'measure', annotationId, hoverId: null });
    return true;
  }

  setMeasureHover(annotationId) {
    if (this.state.mode !== 'measure') return;
    const hoverId = annotationId === this.state.annotationId ? null : annotationId;
    if (this.state.hoverId === hoverId) return;
    this.state.hoverId = hoverId;
    this.onChange?.(this.state);
  }

  commitMeasure(annotationId) {
    if (this.state.mode !== 'measure' || annotationId === this.state.annotationId ||
        !this.system?.annotations?.has(annotationId)) return false;
    const anchorId = this.state.annotationId;
    const result = this.system.createScaleBar?.(anchorId, annotationId);
    if (!result) return false;
    this.setState(idleState());
    // A completed scale bar is already its own clear visual result. Dismiss
    // the source marker card instead of leaving an unrelated endpoint panel
    // floating over it after the second trigger.
    this.system.select?.([]);
    this.system.setXRPanelFocus?.(null);
    return true;
  }

  requestDelete(annotationId) {
    if (!this.enabled || !this.system?.annotations?.has(annotationId)) return false;
    this.cancel();
    this.system.select?.([annotationId]);
    this.setState({ mode: 'delete', annotationId });
    return true;
  }

  deleteNow(annotationId = this.state.annotationId) {
    if (!this.enabled || !this.system?.annotations?.has(annotationId)) return false;
    this.cancel();
    const removed = this.system.remove?.(annotationId);
    if (removed) this.system.select?.([]);
    this.setState(idleState());
    return !!removed;
  }

  activeText() {
    if (this.state.mode !== 'create' && this.state.mode !== 'edit') return '';
    return this.state[this.state.field] || '';
  }

  inputKey(key) {
    const state = this.state;
    if (state.mode !== 'create' && state.mode !== 'edit') return false;
    if (key === 'CANCEL') return this.cancel();
    if (key === 'SAVE') return this.save();
    if (key === 'FIELD') {
      state.field = state.field === 'title' ? 'notes' : 'title';
      state.shift = false;
    } else if (key === 'SHIFT') {
      state.shift = !state.shift;
    } else {
      const field = state.field;
      const limit = field === 'title' ? TITLE_MAX_LENGTH : NOTES_MAX_LENGTH;
      let value = String(state[field] || '');
      if (key === 'BACKSPACE') value = value.slice(0, -1);
      else if (key === 'SPACE' && value.length < limit) value += ' ';
      else if (key === 'ENTER' && field === 'notes' && value.length < limit) value += '\n';
      else if (typeof key === 'string' && key.length === 1 && value.length < limit) {
        value += state.shift ? key.toUpperCase() : key.toLowerCase();
        state.shift = false;
      }
      state[field] = value.slice(0, limit);
    }
    this.syncDraft();
    this.onChange?.(state);
    return true;
  }

  syncDraft() {
    const state = this.state;
    if (state.mode === 'create') {
      this.system.updateXRCreateDraft?.(state.position, state.title);
    } else if (state.mode === 'edit') {
      this.system.updateXREditDraft?.(state.annotationId, state.title, state.notes);
    }
  }

  save() {
    const state = this.state;
    const title = String(state.title || '').trim();
    if ((state.mode !== 'create' && state.mode !== 'edit') || !title) return false;
    let result = null;
    if (state.mode === 'create') {
      result = this.system.create?.({ title, notes: state.notes || '', position: state.position });
    } else {
      result = this.system.update?.(state.annotationId, { title, notes: state.notes || '' });
    }
    if (!result) return false;
    if (state.mode === 'create') this.system.endXRCreateDraft?.({ committed: true });
    else this.system.endXREditDraft?.();
    this.setState(idleState());
    if (result.id !== undefined) {
      this.system.select?.([result.id]);
      this.system.setXRPanelFocus?.(result.id, 'view');
    }
    return true;
  }

  cancel() {
    const state = this.state;
    if (state.mode === 'create') this.system.endXRCreateDraft?.({ committed: false });
    if (state.mode === 'edit') this.system.endXREditDraft?.();
    if (state.mode === 'move' && state.previewPosition) {
      this.system.previewXRMove?.(state.annotationId, state.originalPosition);
    }
    if (state.mode === 'idle') return false;
    this.setState(idleState());
    return true;
  }
}
