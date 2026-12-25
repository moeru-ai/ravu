export class EmptyResponseError extends Error {
  constructor() {
    super('The model returned an empty response without a reason. The response is provisional.')
    this.name = 'EmptyResponseError'
  }
}

export class ModelTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The model did not send an event for ${timeoutMs} ms.`)
    this.name = 'ModelTimeoutError'
  }
}

export class StepCancelledError extends Error {
  constructor() {
    super('The provider cancelled the step.')
    this.name = 'StepCancelledError'
  }
}

export class TransientFailureError extends Error {
  constructor(options?: ErrorOptions) {
    super('The model failed with a temporary failure.', options)
    this.name = 'TransientFailureError'
  }
}
