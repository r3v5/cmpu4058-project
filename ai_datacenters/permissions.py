from rest_framework.permissions import DjangoModelPermissions


class ReadOrModelPermissions(DjangoModelPermissions):
    """Any logged-in user may read; writes need the Django model permission.

    POST needs ``add_datacenter``, PUT and PATCH ``change_datacenter`` and
    DELETE ``delete_datacenter``. The Editor group has add and change; only
    the admin may delete. So editing is a role given in the Django admin,
    not tied to staff status.
    """
