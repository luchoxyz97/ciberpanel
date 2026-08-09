import { useState, type ReactNode } from 'react'
import {
  Dialog, DialogTitle, DialogContent, DialogContentText, DialogActions,
  Button, TextField, Alert
} from '@mui/material'
import { useT } from '../i18n/t'

/**
 * Confirmacion para acciones destructivas.
 *
 * Con `confirmText` obliga a tipear un valor exacto (el nombre de la VM, del
 * usuario, etc.) antes de habilitar el boton. Se usa donde la accion no tiene
 * vuelta atras -- borrar una VM destruye el disco, y el panel gestiona VMs de
 * produccion.
 */
export function ConfirmDialog ({
  open, title, message, confirmLabel, confirmText,
  destructive = true, loading = false, error, onConfirm, onClose
}: {
  open: boolean
  title: string
  message: ReactNode
  confirmLabel?: string
  /** Si se pasa, el usuario debe escribirlo tal cual para habilitar el botón. */
  confirmText?: string
  destructive?: boolean
  loading?: boolean
  error?: string | null
  onConfirm: () => void
  onClose: () => void
}) {
  const t = useT()
  const [typed, setTyped] = useState('')
  const canConfirm = !confirmText || typed === confirmText

  function handleClose () {
    setTyped('')
    onClose()
  }

  return (
    <Dialog open={open} onClose={handleClose} fullWidth maxWidth="xs">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <DialogContentText component="div" sx={{ mb: confirmText ? 2 : 0 }}>{message}</DialogContentText>
        {confirmText && (
          <TextField
            autoFocus fullWidth size="small"
            label={t('common.confirm.typeExact', { value: confirmText })}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>{t('common.actions.cancel')}</Button>
        <Button
          variant="contained"
          color={destructive ? 'error' : 'primary'}
          disabled={!canConfirm || loading}
          onClick={onConfirm}
        >
          {confirmLabel || t('common.actions.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
