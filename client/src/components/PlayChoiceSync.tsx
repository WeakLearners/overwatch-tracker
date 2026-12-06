import { useEffect } from 'react';
import { useFieldConfig } from '../contexts/FieldConfigContext';
import { useMatch } from '../contexts/MatchContext';

// OW-0019: keeps the current mode and role inside the player's chosen lists (Settings, "What you play").
// MatchProvider sits above FieldConfigProvider, so it cannot read the lists itself. This renders nothing.
// A saved mode or role that is no longer chosen moves to the first chosen one. The newest-match follow
// (OW-0017) is refused in MatchContext for an unchosen role, so the selector does not move for it.
export default function PlayChoiceSync() {
  const { loading, playModes, playRoles } = useFieldConfig();
  const { queueMode, setQueueMode, testRole, setTestRole, setAllowedPlay } = useMatch();
  // Set before the effects below run, so the first correction is not refused.
  setAllowedPlay(playModes, playRoles);
  useEffect(() => {
    if (loading) return;
    if (!playModes.includes(queueMode)) setQueueMode(playModes[0]);
  }, [loading, playModes, queueMode, setQueueMode]);
  useEffect(() => {
    if (loading) return;
    if (!playRoles.includes(testRole)) setTestRole(playRoles[0]);
  }, [loading, playRoles, testRole, setTestRole]);
  return null;
}
