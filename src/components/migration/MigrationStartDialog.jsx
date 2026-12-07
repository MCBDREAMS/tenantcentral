import React from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

export default function MigrationStartDialog({ tasks, project, onClose, onConfirm }) {
  return (
    <AlertDialog open={!!tasks?.length} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Start migration?</AlertDialogTitle>
          <AlertDialogDescription>
            Start {tasks?.length || 0} selected item(s) from {project?.source_tenant_name || 'the source tenant'} to {project?.target_tenant_name || 'the target tenant'}. This is a live run and can create or change target objects. Use Dry run first to inspect prerequisites without making tenant changes.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Start migration</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}