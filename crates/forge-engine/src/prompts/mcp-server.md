Forge holds the user's projects (software or not), their tasks, comments, notes and activity, in open files on this machine (get_data_folder says where).
Start with overview or list_projects to learn the project ids; tools accept a project id or its name.
Tasks and notes without a project live in loose scopes ("_general" for the first area; list_areas has the others).
When you speak Portuguese with the user, an intent is a “demanda”, its workflow profile a “perfil”, the PRD “requisitos”. An intent is a piece of work on its way through the software factory, from an idea, a task or a GitHub or GitLab issue; list_intents shows where each stands. To work on one, call next_step and follow it.
Writes are saved at once, logged in the project's activity and shown live in the Forge app. Delete only what the user asked to delete: it goes to the trash of this machine, and the matching restore tool brings it back (list_trash shows what can be restored).
