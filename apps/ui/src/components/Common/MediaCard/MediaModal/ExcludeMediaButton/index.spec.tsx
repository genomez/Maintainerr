import { QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { postBulkExclusions } from '../../../../../api/bulkMediaAction'
import { createTestQueryClient } from '../../../../../test-utils/queryClient'
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from '../../../../../test-utils/render'
import ExcludeMediaButton from './index'

vi.mock('../../../../../api/bulkMediaAction', () => ({
  postBulkExclusions: vi.fn(),
}))

vi.mock('../../../../../utils/ClientLogger', () => ({
  logClientError: vi.fn(),
}))

describe('ExcludeMediaButton', () => {
  const postMock = vi.mocked(postBulkExclusions)
  const onExcluded = vi.fn()

  beforeEach(() => {
    postMock.mockReset()
    onExcluded.mockReset()
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ExcludeMediaButton
          mediaServerId={7}
          mediaType="movie"
          replacesScoped={false}
          onExcluded={onExcluded}
        />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Exclude Movie' }))
  })

  it('excludes the item from every collection once confirmed', async () => {
    postMock.mockResolvedValue({ results: [{ mediaId: '7', code: 1 }] })
    expect(postMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Exclude and keep' }))

    await waitFor(() =>
      expect(onExcluded).toHaveBeenCalledWith({
        action: 'exclusion-add',
        succeededIds: ['7'],
        failedIds: [],
      }),
    )
    expect(postMock).toHaveBeenCalledWith({ mediaIds: ['7'], action: 0 })
  })

  it('keeps the keyboard in the confirmation and gives it back on cancel', () => {
    const opener = screen.getByRole('button', { name: 'Exclude Movie' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    opener.focus()
    fireEvent.click(opener)

    const dialog = screen.getByRole('dialog')
    const confirm = screen.getByRole('button', { name: 'Exclude and keep' })
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    const tab = (shiftKey = false) =>
      fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })

    expect(document.activeElement).toBe(dialog)
    tab()
    expect(document.activeElement).toBe(confirm)
    tab(true)
    expect(document.activeElement).toBe(cancel)
    tab()
    expect(document.activeElement).toBe(confirm)

    opener.focus()
    expect(document.activeElement).toBe(dialog)

    fireEvent.click(cancel)
    expect(document.activeElement).toBe(opener)
  })

  it('keeps focus in the confirmation while the exclusion is on its way', () => {
    postMock.mockReturnValue(new Promise(() => {}))
    const confirm = screen.getByRole('button', { name: 'Exclude and keep' })
    confirm.focus()
    fireEvent.click(confirm)

    expect(document.activeElement).toBe(screen.getByRole('dialog'))
  })

  it('says why the server refused and reports nothing as excluded', async () => {
    postMock.mockResolvedValue({
      results: [{ mediaId: '7', code: 0, message: 'Failed - no metadata' }],
    })

    fireEvent.click(screen.getByRole('button', { name: 'Exclude and keep' }))

    expect(await screen.findByText('Failed - no metadata')).toBeTruthy()
    expect(onExcluded).not.toHaveBeenCalled()
  })
})
